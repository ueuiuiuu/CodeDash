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
  Dataset,
  DatasetItem,
  DatasetWithCount,
  EvalModelConfig,
  EvalPreviewResult,
  EvalRunSummary,
  EvalTargetInput,
  EvaluationRule,
  EvaluationRuleAssignment,
  Evaluator,
  EvaluatorVersion,
  EvaluatorWithLatest,
  Observation,
  RuleWithEvaluators,
  Run,
  RunKind,
  RunStatus,
  RunProgressEntry,
  Score,
  ScoreAggregateRow,
  ScoreCategoryCount,
  ResolvedEvalConnection,
  Trace,
  TraceSessionSummary,
  TraceSetting,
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
      sourceSessionId?: string | null;
      sourceTurnId?: string | null;
    }): Promise<DatasetItem> => bridge().langfuseDatasetItemsCreate(input),
    createMany: (
      datasetId: string,
      items: Array<{ input?: unknown; expectedOutput?: unknown; metadata?: unknown }>,
    ): Promise<DatasetItem[]> => bridge().langfuseDatasetItemsCreateMany(datasetId, items),
    update: (
      id: string,
      patch: { input?: unknown; expectedOutput?: unknown; metadata?: unknown; status?: string },
    ): Promise<DatasetItem | null> => bridge().langfuseDatasetItemsUpdate(id, patch),
    remove: (id: string): Promise<boolean> => bridge().langfuseDatasetItemsDelete(id),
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
    list: (opts?: { status?: RunStatus; kind?: RunKind; sessionId?: string; limit?: number }) =>
      bridge().langfuseRunsList(opts as Record<string, unknown> | undefined) as Promise<Run[]>,
    get: (id: string): Promise<Run | null> => bridge().langfuseRunsGet(id),
    create: (input: {
      kind: RunKind;
      workspaceRoot?: string | null;
      sessionId?: string | null;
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
    /** 重跑：克隆一次执行，parent_run_id 指向原任务 */
    rerun: (id: string): Promise<Run | null> => bridge().langfuseRunsRerun(id),

    /** 执行一个任务：驱动 agent-core 跑一轮对话。立即返回，进度通过通知推送 */
    execute: (payload: {
      runId: string;
      autoContinue?: AutoContinueOptions | null;
      evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null;
    }): Promise<{ started: boolean; reason?: string }> => bridge().langfuseRunsExecute(payload),

    /** 串行执行队列里所有待执行任务（后台执行） */
    executeQueue: (payload?: { limit?: number }) => bridge().langfuseRunsExecuteQueue(payload),

    /** 监听任务状态变化 */
    onChanged: (callback: (payload: { runId: string }) => void): (() => void) =>
      bridge().onLangfuseRunChanged(callback),
  },

  scores: {
    list: (opts?: {
      runId?: string;
      sessionId?: string;
      traceId?: string;
      name?: string;
      evaluatorId?: string;
      limit?: number;
    }) => bridge().langfuseScoresList(opts as Record<string, unknown> | undefined) as Promise<Score[]>,
    aggregate: (opts?: { evaluatorId?: string; sessionId?: string; runId?: string }) =>
      bridge().langfuseScoresAggregate(opts as Record<string, unknown> | undefined) as Promise<
        ScoreAggregateRow[]
      >,
    categories: (opts?: { evaluatorId?: string; sessionId?: string }) =>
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
