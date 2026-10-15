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

export type RunKind = "SESSION" | "EVAL" | "DATASET";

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
  /** 重跑血缘：指向被克隆的那次执行 */
  parent_run_id: string | null;
  workspace_root: string | null;
  session_id: string | null;
  dataset_id: string | null;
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
