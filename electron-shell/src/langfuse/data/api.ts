/**
 * Langfuse 控制台的数据门面
 *
 * 存在的意义：把 `window.udash.langfuse*` 这一大堆平铺方法收拢成按领域分组的对象，
 * 让面板代码写成 `lfApi.datasets.list()` 而不是一长串 window 调用。
 * 同时把"未就绪"这一种失败集中在这里处理，面板不必每处都判空。
 *
 * 这些调用全部是同步风格的 IPC（Electron invoke），一步到主进程的 SQLite，
 * 没有中间服务，所以面板里可以直接 await 后 setState。
 */

import type {
  AutoContinueOptions,
  CompressionMode,
  CreateFromDatasetResult,
  Dataset,
  DatasetItem,
  DatasetWithCount,
  EvalModelConfig,
  EvalPreviewResult,
  EvalRunSummary,
  EvalScope,
  EvalTargetInput,
  EvaluationDetail,
  EvaluationRecord,
  EvaluationRunResult,
  EvaluationRule,
  EvaluationRuleAssignment,
  Evaluator,
  EvaluatorVersion,
  EvaluatorWithLatest,
  ImportSessionsResult,
  Observation,
  PromptVersion,
  RerunFailedResult,
  RuleWithEvaluators,
  Run,
  RunKind,
  RunStatus,
  RunProgressEntry,
  Score,
  ScoreAggregateRow,
  ScoreCategoryCount,
  ResolvedEvalConnection,
  SessionSet,
  SessionSetDetail,
  SessionSetWithCounts,
  Trace,
  TraceSessionSummary,
  TraceSetting,
  UdashSessionSummary,
  VariableMapping,
} from "../../store/langfuse-types";

function bridge() {
  const u = window.udash;
  if (!u) {
    throw new Error("window.udash 未就绪：Langfuse 控制台必须在 Electron 渲染进程中运行");
  }
  return u;
}

export const lfApi = {
  init: (): Promise<{ root: string; exportDir: string }> => bridge().langfuseInit(),
  root: (): Promise<{ root: string; exportDir: string }> => bridge().langfuseRoot(),

  /** 选择导入文件并读回内容 */
  pickImportFile: (
    title?: string,
  ): Promise<{ path: string; name: string; content: string } | null> =>
    bridge().langfusePickImportFile(title),

  datasets: {
    list: (): Promise<DatasetWithCount[]> => bridge().langfuseDatasetsList(),
    get: (id: string): Promise<Dataset | null> => bridge().langfuseDatasetsGet(id),
    create: (input: {
      name: string;
      description?: string | null;
      metadata?: unknown;
      inputSchema?: unknown;
      expectedOutputSchema?: unknown;
    }): Promise<Dataset> => bridge().langfuseDatasetsCreate(input),
    update: (
      id: string,
      patch: { name?: string; description?: string | null; metadata?: unknown },
    ): Promise<Dataset | null> => bridge().langfuseDatasetsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseDatasetsDelete(id),
  },

  datasetItems: {
    list: (opts?: { datasetId?: string; status?: string; limit?: number; offset?: number }) =>
      bridge().langfuseDatasetItemsList(opts as Record<string, unknown> | undefined) as Promise<
        DatasetItem[]
      >,
    get: (id: string): Promise<DatasetItem | null> => bridge().langfuseDatasetItemsGet(id),
    create: (input: {
      datasetId: string;
      input?: unknown;
      expectedOutput?: unknown;
      metadata?: unknown;
      status?: string;
      /** 记忆模式；不传按异步（与 agent-core 默认一致） */
      compressionMode?: CompressionMode;
      sourceSessionId?: string | null;
      sourceTurnId?: string | null;
    }): Promise<DatasetItem> => bridge().langfuseDatasetItemsCreate(input),
    createMany: (
      datasetId: string,
      items: Array<{
        input?: unknown;
        expectedOutput?: unknown;
        metadata?: unknown;
        compressionMode?: CompressionMode;
      }>,
    ): Promise<DatasetItem[]> => bridge().langfuseDatasetItemsCreateMany(datasetId, items),
    update: (
      id: string,
      patch: {
        input?: unknown;
        expectedOutput?: unknown;
        metadata?: unknown;
        status?: string;
        compressionMode?: CompressionMode;
      },
    ): Promise<DatasetItem | null> => bridge().langfuseDatasetItemsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseDatasetItemsDelete(id),
    /**
     * 批量设置记忆模式（同步 / 异步）。
     *
     * 单行下拉传一个 id，批量操作传选中的多个 id —— 两种用法共用同一个 IPC，
     * 因为它落到库里就是一条等价的 UPDATE。
     */
    setCompressionMode: (
      ids: string[],
      mode: CompressionMode,
    ): Promise<{ updated: number }> =>
      bridge().langfuseDatasetItemsSetCompressionMode(ids, mode),
  },

  evaluators: {
    list: (): Promise<EvaluatorWithLatest[]> => bridge().langfuseEvaluatorsList(),
    get: (id: string): Promise<Evaluator | null> => bridge().langfuseEvaluatorsGet(id),
    create: (input: { name: string; type: string; description?: string | null }): Promise<Evaluator> =>
      bridge().langfuseEvaluatorsCreate(input),
    update: (
      id: string,
      patch: { name?: string; type?: string; description?: string | null },
    ): Promise<Evaluator | null> => bridge().langfuseEvaluatorsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseEvaluatorsDelete(id),
    createVersion: (input: {
      evaluatorId: string;
      promptMessages?: unknown;
      outputDefinition?: unknown;
      model?: string | null;
      provider?: string | null;
      modelParams?: unknown;
      ruleConfig?: unknown;
      variableMapping?: unknown;
    }): Promise<EvaluatorVersion> => bridge().langfuseEvaluatorsCreateVersion(input),
    versions: (evaluatorId: string): Promise<EvaluatorVersion[]> =>
      bridge().langfuseEvaluatorsVersions(evaluatorId),
    latest: (evaluatorId: string): Promise<EvaluatorVersion | null> =>
      bridge().langfuseEvaluatorsLatest(evaluatorId),
  },

  rules: {
    list: (): Promise<RuleWithEvaluators[]> => bridge().langfuseRulesList(),
    create: (input: {
      name: string;
      targetObject: string;
      filter?: unknown;
      sampling?: number;
      delay?: number;
    }): Promise<EvaluationRule> => bridge().langfuseRulesCreate(input),
    update: (
      id: string,
      patch: {
        name?: string;
        status?: string;
        targetObject?: string;
        filter?: unknown;
        sampling?: number;
        delay?: number;
      },
    ): Promise<EvaluationRule | null> => bridge().langfuseRulesUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseRulesDelete(id),
    assign: (
      ruleId: string,
      evaluatorId: string,
      mapping?: VariableMapping[] | null,
    ): Promise<EvaluationRuleAssignment> => bridge().langfuseRulesAssign(ruleId, evaluatorId, mapping),
    unassign: (ruleId: string, evaluatorId: string): Promise<boolean> =>
      bridge().langfuseRulesUnassign(ruleId, evaluatorId),
  },

  runs: {
    list: (opts?: {
      status?: RunStatus;
      kind?: RunKind;
      sessionId?: string;
      sessionSetId?: string;
      unassigned?: boolean;
      limit?: number;
    }) => bridge().langfuseRunsList(opts as Record<string, unknown> | undefined) as Promise<Run[]>,
    get: (id: string): Promise<Run | null> => bridge().langfuseRunsGet(id),
    create: (input: {
      kind: RunKind;
      workspaceRoot?: string | null;
      sessionId?: string | null;
      /** 归入哪个会话集；不传就落在「未归类」 */
      sessionSetId?: string | null;
      datasetId?: string | null;
      ruleId?: string | null;
      config?: unknown;
      prompt?: string | null;
    }): Promise<Run> => bridge().langfuseRunsCreate(input),
    update: (
      id: string,
      patch: {
        status?: RunStatus;
        sessionId?: string | null;
        error?: string | null;
        startedAt?: number | null;
        endedAt?: number | null;
        config?: unknown;
      },
    ): Promise<Run | null> => bridge().langfuseRunsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseRunsDelete(id),
    /** 未归类的执行有多少条（会话集列表里「未归类」分组的计数） */
    countUnassigned: (): Promise<number> => bridge().langfuseRunsCountUnassigned(),
    /** 重跑：克隆一次执行，parent_run_id 指向原任务 */
    rerun: (id: string): Promise<Run | null> => bridge().langfuseRunsRerun(id),

    /** 执行一个任务：驱动 agent-core 跑一轮对话。立即返回，进度通过通知推送 */
    execute: (payload: {
      runId: string;
      autoContinue?: AutoContinueOptions | null;
      evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null;
    }): Promise<{ started: boolean; reason?: string }> => bridge().langfuseRunsExecute(payload),

    /** 串行执行会话集里待执行的会话（后台执行） */
    executeQueue: (payload: { sessionSetId: string; limit?: number }) =>
      bridge().langfuseRunsExecuteQueue(payload),

    /** 监听任务状态变化 */
    onChanged: (callback: (payload: { runId: string }) => void): (() => void) =>
      bridge().onLangfuseRunChanged(callback),
  },

  /** 会话集：把数据集跑一遍的结果快照（一个数据集可以跑出多组） */
  sessionSets: {
    list: (): Promise<SessionSetWithCounts[]> => bridge().langfuseSessionSetsList(),
    /** sessionSetId 传 UNASSIGNED_SET_ID 可以看"未归类"这个虚拟分组 */
    get: (sessionSetId: string): Promise<SessionSetDetail | null> =>
      bridge().langfuseSessionSetsGet(sessionSetId),
    create: (input: {
      name: string;
      description?: string | null;
      datasetId?: string | null;
      workspaceRoot?: string | null;
    }): Promise<SessionSet> => bridge().langfuseSessionSetsCreate(input),
    update: (
      id: string,
      patch: {
        name?: string;
        description?: string | null;
        datasetId?: string | null;
        workspaceRoot?: string | null;
      },
    ): Promise<SessionSet | null> => bridge().langfuseSessionSetsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseSessionSetsDelete(id),
    /** 归入/移出：sessionSetId 传 null 表示移出（回到未归类） */
    assign: (payload: { runIds: string[]; sessionSetId: string | null }): Promise<{ moved: number }> =>
      bridge().langfuseSessionSetsAssign(payload),
    /** 从数据集跑出一个会话集：每个条目的 input 变成一个会话，然后立刻整集跑起来 */
    createFromDataset: (payload: {
      datasetId: string;
      name: string;
      description?: string | null;
      workspaceRoot?: string | null;
      autoContinue?: AutoContinueOptions | null;
      /** 工具白名单（RBAC 角色的 toolNames）；不传 = 全量工具 */
      allowedTools?: string[] | null;
      limit?: number;
    }): Promise<CreateFromDatasetResult> => bridge().langfuseSessionSetsCreateFromDataset(payload),
    /** 重跑集里失败的会话（先重置状态再排队） */
    rerunFailed: (payload: {
      sessionSetId: string;
      limit?: number;
    }): Promise<RerunFailedResult> => bridge().langfuseSessionSetsRerunFailed(payload),
    /** 每个数据集被跑成了多少组会话集 */
    countsByDataset: (): Promise<Record<string, number>> =>
      bridge().langfuseSessionSetsCountsByDataset(),
  },

  /**
   * 提示词版本库。
   *
   * 槽位目录（有哪些 key、叫什么、默认文本）在 store/prompts.ts 的 PROMPT_DEFS 里，
   * 这里只管版本的存取与两个激活标记：
   *   console —— 控制台跑会话/任务时用哪一版（按调用传给 agent-core，不碰全局设置）
   *   udash   —— 哪一版推给 UDash（由调用方写 localStorage + config/set，与设置页共用同一套函数）
   */
  prompts: {
    list: (slot?: string): Promise<PromptVersion[]> => bridge().langfusePromptsList(slot),
    create: (input: {
      slot: string;
      name: string;
      content: string;
      note?: string | null;
    }): Promise<PromptVersion> => bridge().langfusePromptsCreate(input),
    update: (
      id: string,
      patch: { name?: string; content?: string; note?: string | null },
    ): Promise<PromptVersion | null> => bridge().langfusePromptsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfusePromptsDelete(id),
    setActive: (
      id: string,
      target: "console" | "udash",
      active: boolean,
    ): Promise<PromptVersion | null> => bridge().langfusePromptsSetActive(id, target, active),
    consoleOverrides: (): Promise<Record<string, string>> =>
      bridge().langfusePromptsConsoleOverrides(),
  },

  /** 评测记录：每次评测都是一条独立记录，带名字与分数 */
  evaluations: {
    create: (payload: {
      sessionSetId: string;
      name: string;
      evaluatorIds: string[];
      scope?: EvalScope;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      temperature?: number;
      maxTokens?: number;
    }): Promise<EvaluationRunResult> => bridge().langfuseEvaluationsCreate(payload),
    list: (opts?: { sessionSetId?: string | null; limit?: number }): Promise<EvaluationRecord[]> =>
      bridge().langfuseEvaluationsList(opts ?? {}),
    get: (payload: { evaluationId: string; evaluatorId?: string | null }): Promise<EvaluationDetail> =>
      bridge().langfuseEvaluationsGet(payload),
    remove: (id: string): Promise<boolean> => bridge().langfuseEvaluationsDelete(id),
  },

  /** 可导入的 UDash 会话（跨项目） */
  udashSessions: {
    list: (): Promise<UdashSessionSummary[]> => bridge().langfuseUdashSessionsList(),
  },

  /** 导入会话到会话集（不给 sessionSetId 就先新建一个集），同时重建追踪数据 */
  importSessions: (payload: {
    sessionSetId?: string | null;
    name?: string | null;
    description?: string | null;
    workspaceRoot?: string | null;
    sessions: Array<{ sessionId: string; workspaceRoot?: string | null }>;
  }): Promise<ImportSessionsResult> => bridge().langfuseSessionSetsImport(payload),

  scores: {
    list: (opts?: {
      runId?: string;
      sessionId?: string;
      sessionSetId?: string;
      unassigned?: boolean;
      traceId?: string;
      name?: string;
      evaluatorId?: string;
      limit?: number;
    }) => bridge().langfuseScoresList(opts as Record<string, unknown> | undefined) as Promise<Score[]>,
    aggregate: (opts?: {
      evaluatorId?: string;
      sessionId?: string;
      sessionSetId?: string;
      unassigned?: boolean;
      runId?: string;
    }) =>
      bridge().langfuseScoresAggregate(opts as Record<string, unknown> | undefined) as Promise<
        ScoreAggregateRow[]
      >,
    categories: (opts?: {
      evaluatorId?: string;
      sessionId?: string;
      sessionSetId?: string;
      unassigned?: boolean;
    }) =>
      bridge().langfuseScoresCategories(opts as Record<string, unknown> | undefined) as Promise<
        ScoreCategoryCount[]
      >,
  },

  traces: {
    /** 会话列表：把 traces 按 session_id 聚合 */
    sessions: (opts?: { limit?: number }) =>
      bridge().langfuseTraceSessions(opts as Record<string, unknown> | undefined) as Promise<
        TraceSessionSummary[]
      >,
    list: (opts?: {
      sessionId?: string;
      workspaceRoot?: string;
      fromTimestamp?: number;
      toTimestamp?: number;
      limit?: number;
      offset?: number;
    }) => bridge().langfuseTracesList(opts as Record<string, unknown> | undefined) as Promise<Trace[]>,
    get: (id: string): Promise<Trace | null> => bridge().langfuseTracesGet(id),
    observations: (traceId: string): Promise<Observation[]> =>
      bridge().langfuseTracesObservations(traceId),
    deleteSession: (sessionId: string): Promise<number> =>
      bridge().langfuseTracesDeleteSession(sessionId),

    /**
     * 从会话记录补建追踪数据。
     * 用于那些在追踪采集上线之前就存在的会话 —— 它们本来永远不会出现在追踪视图里。
     */
    backfill: (
      sessionId: string,
    ): Promise<{ turns: number; observations: number; skippedTurns: number; message: string }> =>
      bridge().langfuseTracesBackfill(sessionId),
  },

  traceSettings: {
    list: (): Promise<TraceSetting[]> => bridge().langfuseTraceSettingsList(),
    set: (workspaceRoot: string, enabled: boolean): Promise<TraceSetting> =>
      bridge().langfuseTraceSettingsSet(workspaceRoot, enabled),
    isEnabled: (workspaceRoot: string | null): Promise<boolean> =>
      bridge().langfuseTraceSettingsIsEnabled(workspaceRoot),
  },

  evalModel: {
    get: (): Promise<EvalModelConfig | null> => bridge().langfuseEvalModelGet(),
    set: (input: {
      mode?: string;
      provider?: string | null;
      baseUrl?: string | null;
      apiKey?: string | null;
      model?: string | null;
      modelParams?: unknown;
    }): Promise<EvalModelConfig> => bridge().langfuseEvalModelSet(input),

    /** 评测实际会用哪个模型（含继承自 UDASH 对话模型的情形） */
    resolved: (): Promise<ResolvedEvalConnection> => bridge().langfuseEvalResolvedConnection(),
  },

  eval: {
    /** 试跑一个评测器（不写库） */
    preview: (payload: {
      evaluatorId: string;
      target: EvalTargetInput;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
    }): Promise<EvalPreviewResult> => bridge().langfuseEvalPreview(payload),

    /** 对已保存会话执行评测 */
    runOnSession: (payload: {
      sessionId: string;
      evaluatorIds: string[];
      scope?: "turn" | "generation" | "both";
      ruleId?: string | null;
      reuseRunId?: string | null;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      temperature?: number;
      maxTokens?: number;
    }): Promise<EvalRunSummary> => bridge().langfuseEvalRunOnSession(payload),

    /** 对单条 trace 执行评测 */
    runOnTrace: (payload: {
      traceId: string;
      evaluatorIds: string[];
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
    }): Promise<EvalRunSummary> => bridge().langfuseEvalRunOnTrace(payload),
  },

  /** 导出落盘：写到 <langfuse 根>/exports 下，返回路径 */
  writeExport: (
    fileName: string,
    content: string,
    subdir?: string,
  ): Promise<{ path: string; dir: string; bytes: number }> =>
    bridge().langfuseWriteExport(fileName, content, subdir),
};
