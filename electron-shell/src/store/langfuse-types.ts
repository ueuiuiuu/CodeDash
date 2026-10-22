/**
 * Langfuse 单例项目的渲染层类型定义
 *
 * 这些类型必须与 electron/langfuse-db.ts 的行类型保持一致，但**不能直接 import**
 * 那个模块：它是主进程代码，依赖 better-sqlite3（原生模块），引入渲染层会打进
 * 浏览器包。做法与 learn-types.ts / learn-db.ts 的关系相同 —— 两边各写一份。
 *
 * 约定（与数据库一致）：
 *   - 字段名是蛇形（与 SQL 列名同形），避免多一层命名转换带来的错配。
 *   - JSON 列的类型是 `string | null`，取值时需要 JSON.parse。UI 层有 parseJson 辅助。
 *   - 所有时间戳是 INTEGER 毫秒（Unix epoch），不是 ISO 字符串。
 */

// ============================================================
// 枚举
// ============================================================

/** 评测器类型：规则型与 LLM 型 */
export type EvaluatorType = "RULE" | "LLM_AS_JUDGE";

export type ScoreDataType = "NUMERIC" | "BOOLEAN" | "CATEGORICAL" | "TEXT";

export type ScoreSource = "EVAL" | "API" | "ANNOTATION";

export type ObservationType =
  | "SPAN"
  | "EVENT"
  | "GENERATION"
  | "AGENT"
  | "TOOL"
  | "CHAIN"
  | "RETRIEVER"
  | "EVALUATOR"
  | "EMBEDDING"
  | "GUARDRAIL";

export type ObservationLevel = "DEBUG" | "DEFAULT" | "WARNING" | "ERROR";

export type RunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

/**
 * 评测粒度。
 *   turn      每个 Turn（一次问答）—— 最常用
 *   generation 每个模型调用
 *   session   整段对话一个对象（回答"这次对话整体达标了吗"）
 *   both      turn + generation
 */
export type EvalScope = "turn" | "generation" | "session" | "both";

export type RunKind = "SESSION" | "EVAL" | "DATASET";

/**
 * 记忆（压缩）模式，与 agent-core `session/create` 的 compressionMode 一一对应。
 *
 *   async  —— 分层注入（热窗口原文 + 冷/热摘要 + 召回）+ 后台压缩，效果延迟一轮生效
 *   sync   —— 全部轮次原文 + 阻塞式全文压缩，越过阈值时本轮立即生效
 *   manual —— 不自动压缩（agent-core 内部语义，控制台目前不暴露）
 *
 * 它是对"这条用例用什么上下文策略跑"的描述，所以挂在数据集条目上：
 * 同一个数据集里可以同时有常规短会话（异步）和压到上下文边界的长会话（同步）。
 */
export type CompressionMode = "async" | "sync" | "manual";

/** 记忆模式的中文标签（面板、会话集列表共用） */
export const COMPRESSION_MODE_LABEL: Record<CompressionMode, string> = {
  async: "异步",
  sync: "同步",
  manual: "手动",
};

/** 记忆模式的一句话说明，用在标题气泡与表单提示里 */
export const COMPRESSION_MODE_HINT: Record<CompressionMode, string> = {
  async: "分层注入 + 后台压缩，压缩效果延迟一轮生效；不阻塞当前轮",
  sync: "全量原文 + 阻塞式全文压缩，越过上下文阈值时本轮立即变短；延迟更高",
  manual: "不自动压缩上下文",
};

/** 规则型评测器支持的算子。字段与算子都是封闭集合，执行器按它解释即可。 */
export type EvaluatorRuleOp =
  | "contains"
  | "not_contains"
  | "regex"
  | "not_regex"
  | "equals"
  | "json_schema"
  | "length_lt"
  | "length_gt"
  | "is_json";

/** 规则型评测器配置（存在 evaluator_versions.rule_config） */
export type RuleConfig = {
  field: "input" | "output" | "metadata" | "toolCalls" | "name";
  op: EvaluatorRuleOp;
  pattern?: string;
  ignoreCase?: boolean;
  threshold?: number;
  schema?: unknown;
  scoreName: string;
  dataType: ScoreDataType;
  hitValue?: number;
  missValue?: number;
  comment?: string;
};

/** LLM 型评测器的输出字段定义（存在 evaluator_versions.output_definition） */
export type OutputDefinition =
  | { dataType: "NUMERIC"; description?: string; minValue?: number; maxValue?: number }
  | { dataType: "BOOLEAN"; description?: string }
  | {
      dataType: "CATEGORICAL";
      description?: string;
      categories: string[];
      allowMultiple?: boolean;
    };

export type PromptMessage = { role: "system" | "user" | "assistant"; content: string };

/** 模板变量 → 被评测对象字段的映射（存在 evaluator_versions.variable_mapping） */
export type VariableMapping = {
  templateVariable: string;
  sourceField: string;
  jsonSelector?: string | null;
};

// ============================================================
// 行类型
// ============================================================

export type Dataset = {
  id: string;
  name: string;
  description: string | null;
  metadata: string | null;
  input_schema: string | null;
  expected_output_schema: string | null;
  created_at: number;
  updated_at: number;
};

/** listDatasets 会带上条目数，用于列表页直接展示 */
export type DatasetWithCount = Dataset & { item_count: number };

export type DatasetItem = {
  id: string;
  dataset_id: string | null;
  status: string;
  /** 跑这条用例时用的记忆模式：async = 分层注入 + 后台压缩，sync = 全量原文 + 阻塞压缩 */
  compression_mode: CompressionMode;
  input: string | null;
  expected_output: string | null;
  metadata: string | null;
  source_session_id: string | null;
  source_turn_id: string | null;
  created_at: number;
  updated_at: number;
};

export type Evaluator = {
  id: string;
  name: string;
  type: EvaluatorType;
  description: string | null;
  created_at: number;
  updated_at: number;
};

export type EvaluatorVersion = {
  id: string;
  evaluator_id: string;
  version: number;
  prompt_messages: string | null;
  output_definition: string | null;
  model: string | null;
  provider: string | null;
  model_params: string | null;
  rule_config: string | null;
  variable_mapping: string | null;
  created_at: number;
};

/** 列表页一次拿到「评测器 + 最新版本 + 版本数」 */
export type EvaluatorWithLatest = Evaluator & {
  latest: EvaluatorVersion | null;
  version_count: number;
};

export type EvaluationRule = {
  id: string;
  name: string;
  status: string;
  target_object: string;
  filter: string | null;
  sampling: number;
  delay: number;
  created_at: number;
  updated_at: number;
};

export type EvaluationRuleAssignment = {
  id: string;
  rule_id: string;
  evaluator_id: string;
  variable_mapping: string | null;
  created_at: number;
};

export type RuleWithEvaluators = EvaluationRule & {
  evaluators: Array<
    EvaluationRuleAssignment & { evaluator_name: string; evaluator_type: EvaluatorType }
  >;
};

export type Run = {
  id: string;
  kind: RunKind;
  status: RunStatus;
  /** 评测记录的名字（kind='EVAL'）。会话用 prompt 当标签 */
  name: string | null;
  /** 重跑血缘：指向被克隆的那次执行 */
  parent_run_id: string | null;
  /**
   * 所属会话集。kind = SESSION 的行是集里的一个「会话」；
   * kind = EVAL 的行是一次「评测记录」，也带上它（表示这次评测针对哪个集）。
   * 历史遗留的执行为 null，UI 里归到「未归类」。
   */
  session_set_id: string | null;
  workspace_root: string | null;
  session_id: string | null;
  dataset_id: string | null;
  /** 这个会话由数据集里的哪一条输入生成（会话集来自数据集时才有） */
  dataset_item_id: string | null;
  rule_id: string | null;
  config_json: string | null;
  error: string | null;
  /** 要发给 Agent 的提示词，重跑与导出会用到 */
  prompt: string | null;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
  updated_at: number;
};

// ============================================================
// 会话集
// ============================================================

/**
 * 「未归类」这个虚拟分组在 IPC 里用的哨兵 id。
 * 它不是真实存在的会话集 —— 未归类指的是"会话集上线之前跑出来的执行"。
 */
export const UNASSIGNED_SET_ID = "__unassigned__";

/** 会话集：把某个数据集的输入跑一遍的结果快照（一个数据集可以跑出多组） */
export type SessionSet = {
  id: string;
  name: string;
  description: string | null;
  /** 来源数据集；导入已有会话建出来的集没有来源 */
  dataset_id: string | null;
  workspace_root: string | null;
  config_json: string | null;
  created_at: number;
  updated_at: number;
};

export type SessionSetWithCounts = SessionSet & {
  /** 来源数据集的名字（同一个数据集可以跑出多组，靠它和时间区分） */
  dataset_name: string | null;
  member_count: number;
  completed_count: number;
  failed_count: number;
  running_count: number;
  /** 集里各会话最近一次评分的时间；null 表示还没评过 */
  last_scored_at: number | null;
  /** 这个集被评测过几次 */
  evaluation_count: number;
};

/** 会话集里的一个会话（落库是一条 kind=SESSION 的 runs） */
export type SessionSetMember = {
  runId: string;
  sessionId: string | null;
  label: string;
  prompt: string | null;
  /** EXECUTED = 在控制台里跑出来的；IMPORTED = 从 UDash 已有会话导入的 */
  source: "EXECUTED" | "IMPORTED";
  workspaceRoot: string | null;
  status: RunStatus;
  error: string | null;
  turns: number;
  durationMs: number | null;
  createdAt: number;
  scoreCount: number;
  lastScoredAt: number | null;
};

export type SessionSetDetail = {
  set: SessionSet;
  members: SessionSetMember[];
  /** 这个集评过几次（只给名字和时间，结论去评测结果栏看） */
  evaluations: Array<{
    id: string;
    name: string;
    status: RunStatus;
    createdAt: number;
    scoreCount: number;
    scoreNames: string[];
  }>;
};

/** 提示词版本。槽位目录在 store/prompts.ts 的 PROMPT_DEFS 里 */
export type PromptVersion = {
  id: string;
  /** 槽位：system.main / tool.Bash / ... */
  slot: string;
  name: string;
  content: string;
  note: string | null;
  /** 1 = 控制台跑会话/任务时用这一版 */
  active_in_console: number;
  /** 1 = 这一版被推到了 UDash（写进 agent-core 的 config.promptOverrides） */
  pushed_to_udash: number;
  created_at: number;
  updated_at: number;
};

/** 一次评测的记录（kind='EVAL' 的 runs） */
export type EvaluationRecord = Run & {  session_set_name: string | null;
  score_count: number;
  /** 这次评测产出的分数名 */
  score_names: string[];
};

/** 某一次评测的结论 */
export type EvaluationDetail = {
  evaluation: {
    id: string;
    name: string;
    sessionSetId: string | null;
    sessionSetName: string | null;
    status: RunStatus;
    createdAt: number;
    startedAt: number | null;
    endedAt: number | null;
    error: string | null;
    scoreCount: number;
    scoreNames: string[];
    evaluatorIds: string[];
    scope: string | null;
  };
  overall: ScoreAggregateRow[];
  categories: ScoreCategoryCount[];
  members: Array<SessionSetMember & { scoredCount: number; scores: ScoreAggregateRow[] }>;
  memberCount: number;
  /** 有几个会话在这次评测里产出了分 */
  scoredMembers: number;
};

/** 可导入的 UDash 会话（跨项目） */
export type UdashSessionSummary = {
  sessionId: string;
  title: string;
  workspaceRoot: string | null;
  createdAt: number;
  turnCount: number;
  /** 已经导入到某个会话集时的归属，用于提示"已导入" */
  sessionSetId: string | null;
  sessionSetName: string | null;
};

export type ImportSessionsResult = {
  sessionSetId: string;
  sessionSetName: string | null;
  imported: Array<{ sessionId: string; runId: string; turns: number; observations: number }>;
  skipped: Array<{ sessionId: string; reason: string }>;
};

/** 整集评测（一次评测记录）跑完的结果：汇总 + 逐个会话的结果 */
export type EvaluationRunResult = {
  /** 评测记录 id（scores.run_id 指向它） */
  evaluationId: string;
  runId: string;
  /** 评测的名字 */
  name: string;
  sessionSetId: string;
  status: RunStatus;
  memberCount: number;
  evaluatedCount: number;
  targetCount: number;
  evaluatorCount: number;
  scoreCount: number;
  failureCount: number;
  failures: Array<{
    scoreName: string;
    evaluatorId: string;
    error: string;
    sessionId: string;
    traceId?: string | null;
  }>;
  perSession: Array<{
    runId: string;
    sessionId: string;
    label: string;
    targetCount: number;
    scoreCount: number;
    failureCount: number;
    failures: Array<{ scoreName: string; error: string }>;
    /** 非 null 表示这个会话被跳过（没有可评测内容 / 出错） */
    skipped: string | null;
  }>;
  elapsedMs: number;
};

/** 从数据集跑出一个会话集的结果 */
export type CreateFromDatasetResult = {
  sessionSetId: string;
  sessionSetName: string;
  datasetName: string;
  /** 实际建出来并开始跑的会话数 */
  caseCount: number;
  /** 因为条目输入为空而没建会话的那些条目 */
  skipped: Array<{ itemId: string; reason: string }>;
  queue: { started: boolean; reason?: string; processed: number };
};

/** 重跑失败会话的结果 */
export type RerunFailedResult = {
  /** 被重置为待执行的条数 */
  reset: number;
  started: boolean;
  reason?: string;
  processed: number;
};

export type Score = {
  id: string;
  run_id: string | null;
  session_id: string | null;
  trace_id: string | null;
  observation_id: string | null;
  dataset_item_id: string | null;
  name: string;
  value: number | null;
  string_value: string | null;
  data_type: ScoreDataType;
  source: ScoreSource;
  comment: string | null;
  metadata: string | null;
  evaluator_id: string | null;
  evaluation_rule_id: string | null;
  timestamp: number;
  created_at: number;
};

export type Trace = {
  id: string;
  session_id: string;
  workspace_root: string | null;
  name: string | null;
  timestamp: number;
  input: string | null;
  output: string | null;
  metadata: string | null;
  created_at: number;
  updated_at: number;
};

export type Observation = {
  id: string;
  trace_id: string;
  parent_observation_id: string | null;
  type: ObservationType;
  name: string | null;
  level: ObservationLevel;
  status_message: string | null;
  start_time: number;
  end_time: number | null;
  completion_start_time: number | null;
  model: string | null;
  model_parameters: string | null;
  input: string | null;
  output: string | null;
  metadata: string | null;
  usage_details: string | null;
  cost_details: string | null;
  input_usage: number | null;
  output_usage: number | null;
  total_usage: number | null;
  input_cost: number | null;
  output_cost: number | null;
  total_cost: number | null;
  tool_definitions: string | null;
  tool_calls: string | null;
  tool_call_names: string | null;
  created_at: number;
};

export type TraceSetting = {
  workspace_root: string;
  enabled: number;
  updated_at: number;
};

export type EvalModelConfig = {
  id: string;
  /** inherit = 跟随 UDASH 的对话模型；custom = 用下面的自定义配置 */
  mode: string;
  provider: string | null;
  base_url: string | null;
  api_key: string | null;
  model: string | null;
  model_params: string | null;
  updated_at: number;
};

// ============================================================
// 聚合视图类型
// ============================================================

/** 追踪页左栏的会话列表 */
export type TraceSessionSummary = {
  session_id: string;
  workspace_root: string | null;
  trace_count: number;
  observation_count: number;
  first_ts: number;
  last_ts: number;
  total_cost: number | null;
  total_usage: number | null;
};

/** 评测结果页的按分数名聚合 */
export type ScoreAggregateRow = {
  name: string;
  data_type: ScoreDataType;
  count: number;
  avg_value: number | null;
  min_value: number | null;
  max_value: number | null;
};

/** 分类分的取值分布 */
export type ScoreCategoryCount = {
  name: string;
  string_value: string | null;
  count: number;
};

// ============================================================
// 评测执行
// ============================================================

/** 一条评测产出（落库前/预览时的形态） */
export type EvalScoreDraft = {
  name: string;
  dataType: ScoreDataType;
  value?: number | null;
  stringValue?: string | null;
  comment?: string | null;
};

/** 试跑结果：不写库，只用于面板预览 */
export type EvalPreviewResult = {
  kind: EvaluatorType;
  drafts: EvalScoreDraft[];
  /** LLM 型才有：模板变量实际抽到的值，便于排查"变量没填进去" */
  variables: Record<string, string> | null;
};

/** 一次批量评测的结果摘要 */
export type EvalRunSummary = {
  runId: string;
  targetCount: number;
  evaluatorCount: number;
  scoreCount: number;
  failureCount: number;
  failures: Array<{
    scoreName: string;
    evaluatorId: string;
    traceId?: string | null;
    observationId?: string | null;
    error: string;
  }>;
  elapsedMs: number;
  status: RunStatus;
};

/** 被评测对象的可编辑形态（面板里的"试跑"输入框） */
export type EvalTargetInput = {
  input?: unknown;
  output?: unknown;
  metadata?: unknown;
  toolCalls?: string[] | null;
  name?: string | null;
  expectedOutput?: unknown;
};

/** 评测实际会用哪个模型（可能是继承自 UDASH 的对话模型） */
export type ResolvedEvalConnection =
  | {
      ok: true;
      mode: string;
      source: "override" | "custom" | "inherit";
      baseUrl: string;
      model: string;
      /** 掩码后的 Key，设置页不显示明文 */
      apiKeyMasked: string;
    }
  | { ok: false; mode: string; error: string };

// ============================================================
// 任务自动推进
// ============================================================

/** 自动推进参数：跑完一轮后由裁判模型决定是否继续、以及下一条指令 */
export type AutoContinueOptions = {
  enabled: boolean;
  /** 最多额外推进几轮（不含第一轮） */
  maxIterations?: number;
  /** 整个任务的总超时（毫秒） */
  timeoutMs?: number;
  /** 单独的裁判模型名；留空沿用评测模型 */
  judgeModel?: string | null;
  /** 额外的完成标准，写给裁判看 */
  criteria?: string | null;
};

/**
 * 每轮的进度记录，存在 runs.config_json.progress 里。
 * 面板据此渲染"任务执行过程"，不需要去猜。
 */
export type RunProgressEntry = {
  turn?: number;
  /** 这一轮发出去的指令 */
  message?: string;
  /** 这一轮 Agent 的产出 */
  output?: string;
  elapsedMs?: number;
  /**
   * 这一轮的输入是不是"预先写好的"。
   * true = 来自数据集条目里写的第 N 轮输入；false = 自动推进时裁判写的指令。
   * 老记录里没有这个字段（那时还没有多轮输入），所以是可选。
   */
  preset?: boolean;
  /** 裁判对"要不要继续"的判定 */
  judge?: { done?: boolean; reason?: string; nextMessage?: string; error?: string };
  /** 执行层面的错误 */
  error?: string;
  at: number;
};

// ============================================================
// 展示辅助
// ============================================================

/** 安全解析 JSON 列。坏数据返回 fallback，避免一条脏行炸掉整页。 */
export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 任务状态的中文标签与排序用色阶 */
export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  PENDING: "排队中",
  RUNNING: "执行中",
  COMPLETED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
};

export const OBSERVATION_TYPE_LABEL: Record<ObservationType, string> = {
  SPAN: "步骤",
  EVENT: "事件",
  GENERATION: "模型调用",
  AGENT: "Agent",
  TOOL: "工具",
  CHAIN: "链",
  RETRIEVER: "检索",
  EVALUATOR: "评测器",
  EMBEDDING: "嵌入",
  GUARDRAIL: "护栏",
};
