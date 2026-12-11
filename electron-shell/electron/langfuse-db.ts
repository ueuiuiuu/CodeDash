/**
 * Langfuse 单例项目的 SQLite 数据层
 *
 * 承载四类东西：
 *   1. 评测集      datasets / dataset_items
 *   2. 评测器       evaluators / evaluator_versions（规则型与 LLM 型共用一张版本表）
 *   3. 评测规则与执行 evaluation_rules / evaluation_rule_assignments / runs / scores
 *   4. 追踪数据     traces / observations（外加 trace_settings 采集开关）
 *
 * 领域模型参考 Langfuse v4 的 Prisma schema（Dataset / Evaluator / EvaluatorVersion /
 * EvaluationRule / JobConfiguration / Score），但做了三处刻意简化：
 *   - 去掉数据集版本化列（valid_from / valid_to / is_deleted）。Langfuse 用它们做
 *     "历史版本可查询"，本项目的评测集不需要，留着只会让每个查询都要带时间条件。
 *   - 去掉 remote experiment 相关字段。
 *   - Score 不再下沉到 ClickHouse，直接落 SQLite 表。
 *
 * 为什么放在 Electron 主进程：与 learn-db.ts 同理 —— agent-core 是独立 Node 子进程，
 * 原生模块需匹配 ABI；主进程里 better-sqlite3 已验证可用。且 agent-core 本就不直接
 * 碰磁盘，所有 I/O 走 host RPC 回到主进程，把数据库操作放进同一条通道最一致。
 *
 * 本模块不依赖 electron，便于单测；路径由调用方注入。
 *
 * 时间戳约定：全库统一用 INTEGER 毫秒（Unix epoch）。理由：
 *   - 事件时间（trace / observation / score）需要做加减法算耗时与分桶，
 *     整数比 ISO 字符串省一层解析，也与 agent-core 里 Date.now() 的量纲一致。
 *   - 排序与范围查询直接用整数比较，不依赖字符串比较的正确性。
 *   展示层负责格式化，故库里存的值不追求肉眼可读。
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type LangfuseDb = Database.Database;

// ============================================================
// 类型
// ============================================================

/** 评测器类型。规则型与 LLM 型是本项目要支持的两类。 */
export type EvaluatorType = "RULE" | "LLM_AS_JUDGE";

/** 评分值类型，与 Langfuse 的 ScoreDataType 对齐（去掉 CORRECTION）。 */
export type ScoreDataType = "NUMERIC" | "BOOLEAN" | "CATEGORICAL" | "TEXT";

/** 评分来源：评测产出 / 外部 API 写入 / 人工标注。 */
export type ScoreSource = "EVAL" | "API" | "ANNOTATION";

/** 观测类型，枚举与 Langfuse 的 ObservationType 一致，便于将来对接其前端组件。 */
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

/** 任务状态机。CANCELLED 与 FAILED 分开，便于区分"人停的"和"跑挂的"。 */
export type RunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

/** 任务种类：跑一个 Agent 会话 / 跑一轮评测 / 跑一个数据集。 */
export type RunKind = "SESSION" | "EVAL" | "DATASET";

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

/** 规则型评测器的配置。字段与算子都是封闭集合，执行器按它解释即可，不需要真沙箱。 */
export type RuleConfig = {
  /** 取观测的哪个字段做判定 */
  field: "input" | "output" | "metadata" | "toolCalls" | "name";
  op: EvaluatorRuleOp;
  /** contains / not_contains / regex / not_regex / equals 需要 */
  pattern?: string;
  ignoreCase?: boolean;
  /** length_lt / length_gt 的阈值（按字符数） */
  threshold?: number;
  /** json_schema 需要：一个 JSON Schema 对象 */
  schema?: unknown;
  /** 判定的输出配置：分数名与数据类型 */
  scoreName: string;
  dataType: ScoreDataType;
  /** BOOLEAN 命中时给 1，未命中给 0；NUMERIC 命中给 hitValue、未命中给 missValue */
  hitValue?: number;
  missValue?: number;
  comment?: string;
};

/** LLM 型评测器的输出字段定义，编译成 JSON Schema 交给模型。 */
export type OutputDefinition =
  | { dataType: "NUMERIC"; description?: string; minValue?: number; maxValue?: number }
  | { dataType: "BOOLEAN"; description?: string }
  | {
      dataType: "CATEGORICAL";
      description?: string;
      categories: string[];
      /** 允许一题命中多个类别（会产出多条 score） */
      allowMultiple?: boolean;
    };

export type PromptMessage = { role: "system" | "user" | "assistant"; content: string };

/** 模板变量 → 被评测对象字段的映射。 */
export type VariableMapping = {
  templateVariable: string;
  /** 从会话/观测的哪个字段取：input / output / metadata / expectedOutput / ... */
  sourceField: string;
  /** 可选 JSONPath 式选择器（如 `usage.total`），留空表示整取 */
  jsonSelector?: string | null;
};

// ============================================================
// 行类型
// ============================================================

export type DatasetRow = {
  id: string;
  name: string;
  description: string | null;
  metadata: string | null;
  input_schema: string | null;
  expected_output_schema: string | null;
  created_at: number;
  updated_at: number;
};

/**
 * 记忆（压缩）模式：与 agent-core `session/create` 接受的取值一一对应。
 *
 *   async  —— 分层注入（热窗口原文 + 冷/热摘要 + 召回）+ 后台压缩，效果延迟一轮生效
 *   sync   —— 全部轮次原文 + 阻塞式全文压缩，越过阈值时本轮立即生效
 *   manual —— 不自动压缩（agent-core 内部另有语义，控制台目前不暴露）
 *
 * 它决定的是"这条用例用什么上下文策略跑"，所以挂在**条目**上而不是全局设置上：
 * 同一个数据集里可以既有要用异步模式跑的常规会话，也有要压到上下文边界的长会话。
 */
export type CompressionMode = "async" | "sync" | "manual";

export type DatasetItemRow = {
  id: string;
  dataset_id: string | null;
  status: string;
  /** 跑这条用例时用的记忆模式；见 CompressionMode */
  compression_mode: string;
  input: string | null;
  expected_output: string | null;
  metadata: string | null;
  source_session_id: string | null;
  source_turn_id: string | null;
  created_at: number;
  updated_at: number;
};

export type EvaluatorRow = {
  id: string;
  name: string;
  type: EvaluatorType;
  description: string | null;
  created_at: number;
  updated_at: number;
};

export type EvaluatorVersionRow = {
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

export type EvaluationRuleRow = {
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

export type EvaluationRuleAssignmentRow = {
  id: string;
  rule_id: string;
  evaluator_id: string;
  variable_mapping: string | null;
  created_at: number;
};

export type RunRow = {
  id: string;
  kind: RunKind;
  status: RunStatus;
  /** 评测记录的名字（kind='EVAL'）。会话用 prompt 当标签，不需要这个字段 */
  name: string | null;
  /** 重跑血缘：指向被克隆的那次执行 */
  parent_run_id: string | null;
  /**
   * 所属会话集。
   *   kind = SESSION 的行是会话集里的一个「会话」（成员）；
   *   kind = EVAL 的行是一次「评测记录」，也带上它（表示这次评测针对哪个集）。
   * 历史遗留的执行（本列还没来得及有值时）为 null，UI 里归到「未归类」。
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

/** 会话集（控制台里"任务"的位置）。一次对话是一条 runs，一个集是若干条 runs。 */
export type SessionSetRow = {
  id: string;
  name: string;
  description: string | null;
  /** 这个集是"把哪个数据集的输入跑了一遍"；导入已有会话建出来的集没有来源数据集 */
  dataset_id: string | null;
  /** 这个集默认在哪跑（导入的会话可能来自别的项目，所以只是预填值） */
  workspace_root: string | null;
  config_json: string | null;
  created_at: number;
  updated_at: number;
};

export type ScoreRow = {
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

export type TraceRow = {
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

export type ObservationRow = {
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

export type TraceSettingRow = {
  workspace_root: string;
  enabled: number;
  updated_at: number;
};

export type EvalModelConfigRow = {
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
// 工具
// ============================================================

function nowMs(): number {
  return Date.now();
}

/** 生成实体主键。Langfuse 用 cuid，这里用 UUID，语义等价。 */
export function genId(): string {
  return randomUUID();
}

/** 序列化为 JSON 文本；undefined / null 落库为 NULL 而不是字符串 "null"。 */
function toJson(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  return JSON.stringify(v);
}

/** 从 JSON 文本反序列化；坏数据不抛错，返回 fallback，避免一条脏行炸掉整个列表。 */
function fromJson<T>(v: string | null | undefined, fallback: T): T {
  if (v === null || v === undefined || v === "") return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/** 关闭外键时执行（供批量删除/恢复使用） */
function withForeignKeys(db: LangfuseDb, on: boolean, fn: () => void): void {
  db.pragma(`foreign_keys = ${on ? "ON" : "OFF"}`);
  try {
    fn();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// ============================================================
// 表结构
// ============================================================

const DDL = `
CREATE TABLE IF NOT EXISTS datasets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  metadata TEXT,
  input_schema TEXT,
  expected_output_schema TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- dataset_id 用 ON DELETE SET NULL 而不是 CASCADE：删数据集不该静默带走条目，
-- 悬空条目会在 openLangfuseDb 的恢复流程里被迁进「（已删除数据集）」占位集。
CREATE TABLE IF NOT EXISTS dataset_items (
  id TEXT PRIMARY KEY,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  compression_mode TEXT NOT NULL DEFAULT 'async',
  input TEXT,
  expected_output TEXT,
  metadata TEXT,
  source_session_id TEXT,
  source_turn_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluators (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 定义随版本走，类型挂在 evaluators 上（与 Langfuse 一致：执行时总取最新版本）。
CREATE TABLE IF NOT EXISTS evaluator_versions (
  id TEXT PRIMARY KEY,
  evaluator_id TEXT NOT NULL REFERENCES evaluators(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  prompt_messages TEXT,
  output_definition TEXT,
  model TEXT,
  provider TEXT,
  model_params TEXT,
  rule_config TEXT,
  variable_mapping TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (evaluator_id, version)
);

CREATE TABLE IF NOT EXISTS evaluation_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  target_object TEXT NOT NULL,
  filter TEXT,
  sampling REAL NOT NULL DEFAULT 1,
  delay INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluation_rule_assignments (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES evaluation_rules(id) ON DELETE CASCADE,
  evaluator_id TEXT NOT NULL REFERENCES evaluators(id) ON DELETE CASCADE,
  variable_mapping TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (rule_id, evaluator_id)
);

-- 会话集：一组会话的容器，也就是"把某个数据集的输入跑一遍"的结果快照。
--   数据集（一批输入）→ 一个会话集（跑出来的一次结果）；同一个数据集可以跑出多组，
--   所以 session_sets.dataset_id 是多对一：用它区分"哪次跑的"。
--   一次对话 = 一条 runs（kind = SESSION）；
--   一个会话集 = 若干条 runs（runs.session_set_id 指向这里）。
-- 为什么单独一张表而不是让 runs 自引用当容器：runs 身上全是"执行"字段
-- （status/session_id/prompt/progress），容器语义塞进去会让两边都别扭。
CREATE TABLE IF NOT EXISTS session_sets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE SET NULL,
  workspace_root TEXT,
  config_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  -- 评测记录的名字（kind='EVAL' 的行才有意义）。评测要能被人认出来是哪一次，
  -- 所以它必须有名字，而不是靠 id 前缀。
  name TEXT,
  parent_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  session_set_id TEXT REFERENCES session_sets(id) ON DELETE SET NULL,
  workspace_root TEXT,
  session_id TEXT,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE SET NULL,
  -- 这个会话是由数据集里的哪一条输入生成的。因为会话就是从条目生成的，
  -- 这层对应关系是精确的，不是猜的 —— 评测时顺它把条目的 expectedOutput 带进对象。
  dataset_item_id TEXT REFERENCES dataset_items(id) ON DELETE SET NULL,
  rule_id TEXT REFERENCES evaluation_rules(id) ON DELETE SET NULL,
  config_json TEXT,
  error TEXT,
  prompt TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 提示词版本库。
--
-- 槽位（slot）就是 UDash 里那套 keys：system.main / plan.system / study.system /
-- langfuse.system / subagent.explore 这些系统提示词，以及 tool.<工具名> 的工具描述。
-- 一个槽位可以存多个版本，两个激活标记互斥（同一槽位各自最多一个）：
--   active_in_console —— Langfuse 控制台跑会话/任务时用哪一版（按调用传给 agent-core，不改全局设置）
--   pushed_to_udash   —— 哪一版被推到了 UDash（写进 agent-core 的 config.promptOverrides，
--                        主界面聊天也用它）。推的时候由渲染层写 localStorage + config/set，
--                        与「设置 → 提示词」页走同一套函数，避免两条写入路径互相覆盖。
CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY,
  slot TEXT NOT NULL,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  note TEXT,
  active_in_console INTEGER NOT NULL DEFAULT 0,
  pushed_to_udash INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 评分结果。id 由调用方按「runId + scoreName + 序号」确定性生成（uuid v5），
-- 所以重跑同一任务会命中主键冲突并走 DO UPDATE，天然幂等。
CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  session_id TEXT,
  trace_id TEXT,
  observation_id TEXT,
  dataset_item_id TEXT REFERENCES dataset_items(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  value REAL,
  string_value TEXT,
  data_type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'EVAL',
  comment TEXT,
  metadata TEXT,
  evaluator_id TEXT REFERENCES evaluators(id) ON DELETE SET NULL,
  evaluation_rule_id TEXT REFERENCES evaluation_rules(id) ON DELETE SET NULL,
  timestamp INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- 追踪数据。一条 trace 对应 UDASH 的一个 Turn；session_id 把多个 Turn 聚成会话。
-- 这里的 session_id 指向 agent-core 的会话 JSON 文件，不是本库的表，故无外键。
CREATE TABLE IF NOT EXISTS traces (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_root TEXT,
  name TEXT,
  timestamp INTEGER NOT NULL,
  input TEXT,
  output TEXT,
  metadata TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL REFERENCES traces(id) ON DELETE CASCADE,
  parent_observation_id TEXT,
  type TEXT NOT NULL,
  name TEXT,
  level TEXT NOT NULL DEFAULT 'DEFAULT',
  status_message TEXT,
  start_time INTEGER NOT NULL,
  end_time INTEGER,
  completion_start_time INTEGER,
  model TEXT,
  model_parameters TEXT,
  input TEXT,
  output TEXT,
  metadata TEXT,
  usage_details TEXT,
  cost_details TEXT,
  input_usage REAL,
  output_usage REAL,
  total_usage REAL,
  input_cost REAL,
  output_cost REAL,
  total_cost REAL,
  tool_definitions TEXT,
  tool_calls TEXT,
  tool_call_names TEXT,
  created_at INTEGER NOT NULL
);

-- 按项目开关追踪采集。
CREATE TABLE IF NOT EXISTS trace_settings (
  workspace_root TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- 评测专用模型。
--   mode='inherit' 跟随 UDASH 当前的对话模型（实时从 agent-core 的 config 读取，不复制），
--                  这样用户在 UDash 设置里换了模型，评测自动跟着换。
--   mode='custom'  用下面存的 base_url / api_key / model（评测想单独用一个便宜稳定的模型时用）。
CREATE TABLE IF NOT EXISTS eval_model_config (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'inherit',
  provider TEXT,
  base_url TEXT,
  api_key TEXT,
  model TEXT,
  model_params TEXT,
  updated_at INTEGER NOT NULL
);
`;

/**
 * 索引单独执行，且必须在 migrate() 之后。
 *
 * 原因同 learn-db：若索引引用了迁移才补上的列，先建索引会抛 "no such column"，
 * 整个 open 失败，迁移就永远没机会跑。
 */
const DDL_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_dataset_items_dataset ON dataset_items(dataset_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evaluator_versions_evaluator ON evaluator_versions(evaluator_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_rule_assignments_rule ON evaluation_rule_assignments(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_assignments_evaluator ON evaluation_rule_assignments(evaluator_id);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_parent ON runs(parent_run_id);
CREATE INDEX IF NOT EXISTS idx_runs_session_set ON runs(session_set_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_session_sets_updated ON session_sets(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_run ON scores(run_id);
CREATE INDEX IF NOT EXISTS idx_scores_session ON scores(session_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_scores_trace ON scores(trace_id);
CREATE INDEX IF NOT EXISTS idx_scores_name ON scores(name, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_traces_session ON traces(session_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_traces_time ON traces(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_traces_workspace ON traces(workspace_root, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_observations_trace ON observations(trace_id, start_time);
CREATE INDEX IF NOT EXISTS idx_observations_parent ON observations(parent_observation_id);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_slot ON prompt_versions(slot, created_at DESC);
`;

/** 期望存在的列 → 类型。用于无框架的 ALTER TABLE 式迁移（照抄 learn-db 的做法）。 */
const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
  runs: { prompt: "TEXT", session_set_id: "TEXT", dataset_item_id: "TEXT", name: "TEXT" },
  session_sets: { dataset_id: "TEXT" },
  scores: { dataset_item_id: "TEXT" },
  traces: { workspace_root: "TEXT" },
  // 记忆模式（同步 / 异步压缩）挂在条目上：老库补列后统一落到默认的异步模式，
  // 与 agent-core 不带 compressionMode 时的默认行为一致，行为不会悄悄改变。
  dataset_items: { compression_mode: "TEXT DEFAULT 'async'" },
  // 早期版本没有 mode 列（只能自定义模型）。默认 inherit 之后，
  // 老库升级上来会变成"跟随 UDASH 对话模型"，而它原来的自定义配置仍在表里，
  // 用户想要旧行为只需在设置里切回 custom。
  eval_model_config: { mode: "TEXT DEFAULT 'inherit'" },
};

/** 数据集被删后，其悬空条目迁入的占位数据集名 */
export const RECOVERED_DATASET_NAME = "（已删除数据集）";

/**
 * 把数据集条目的 `input` 解析成"按轮次的输入列表"。
 *
 * 为什么需要这个：数据集的条目就是"一次会话的输入"，而一次会话可能有**多轮**输入
 * （第一轮交给 Agent，它答完后第二轮接着发 —— 和 UDash 的 Chain 是一个意思）。
 * 库里存的是 JSON 文本，历史上出现过三种形态，都要能读：
 *   1. `{"turns": ["第一轮", "第二轮"]}`  —— 编辑器现在的写法
 *   2. `"一句话"`                        —— 早期把整段输入当字符串存
 *   3. 其它任意 JSON                     —— 当结构化参数用，序列化成一整轮
 * 解析不出来就返回空数组，让调用方把它当成"这条条目没内容"处理。
 */
export function itemInputTurns(rawInput: string | null | undefined): string[] {
  const text = String(rawInput ?? "").trim();
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // 不是 JSON 就当作一整轮纯文本（用户直接粘一段话进来是最常见的用法）
    return [text];
  }
  const asTurns = (v: unknown): string[] | null =>
    Array.isArray(v) ? v.map((x) => String(x ?? "")).filter((s) => s.trim()) : null;

  if (typeof value === "string") return value.trim() ? [value] : [];
  if (Array.isArray(value)) return asTurns(value) ?? [];
  if (value && typeof value === "object" && "turns" in (value as Record<string, unknown>)) {
    return asTurns((value as { turns: unknown }).turns) ?? [];
  }
  return [JSON.stringify(value, null, 2)];
}

/** 条目 `input` 的规范写法：多轮文本统一成 `{"turns": [...]}`（单轮也一样，保持一种形态） */
export function buildItemInput(turns: string[]): unknown {
  return { turns: turns.map((t) => String(t ?? "")).filter((t) => t.trim()) };
}

// ============================================================
// 初始化
// ============================================================

/** 打开（或创建）数据库并完成建表 + 迁移 + 孤儿恢复。幂等。 */
export function openLangfuseDb(dbPath: string): LangfuseDb {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(DDL);
  migrate(db);
  db.exec(DDL_INDEXES);
  recoverOrphanDatasetItems(db);
  return db;
}

/** 用 PRAGMA table_info 检查缺失列并 ALTER TABLE 补齐 */
function migrate(db: LangfuseDb): void {
  for (const [table, columns] of Object.entries(EXPECTED_COLUMNS)) {
    const existing = new Set(
      (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name),
    );
    for (const [col, type] of Object.entries(columns)) {
      if (!existing.has(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      }
    }
  }
}

/**
 * 把 dataset_id 失效（NULL 或指向不存在的数据集）的条目迁进「（已删除数据集）」。
 * 与 learn-db 的「恢复文件夹」同策略：不删数据，只让它始终可见。
 */
function recoverOrphanDatasetItems(db: LangfuseDb): void {
  const orphans = db
    .prepare(
      `SELECT id FROM dataset_items
       WHERE dataset_id IS NULL
          OR dataset_id NOT IN (SELECT id FROM datasets)`,
    )
    .all() as Array<{ id: string }>;
  if (orphans.length === 0) return;

  withForeignKeys(db, false, () => {
    let placeholder = db
      .prepare(`SELECT id FROM datasets WHERE name = ?`)
      .get(RECOVERED_DATASET_NAME) as { id: string } | undefined;
    if (!placeholder) {
      const ts = nowMs();
      const id = genId();
      db.prepare(
        `INSERT INTO datasets (id, name, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        id,
        RECOVERED_DATASET_NAME,
        "数据集被删除后，其条目自动迁入此处，避免数据静默丢失。",
        ts,
        ts,
      );
      placeholder = { id };
    }
    const stmt = db.prepare(`UPDATE dataset_items SET dataset_id = ? WHERE id = ?`);
    const tx = db.transaction((ids: string[]) => {
      for (const id of ids) stmt.run(placeholder!.id, id);
    });
    tx(orphans.map((o) => o.id));
  });
}

// ============================================================
// 数据集
// ============================================================

export function createDataset(
  db: LangfuseDb,
  input: {
    name: string;
    description?: string | null;
    metadata?: unknown;
    inputSchema?: unknown;
    expectedOutputSchema?: unknown;
  },
): DatasetRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO datasets (id, name, description, metadata, input_schema, expected_output_schema, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name,
    input.description ?? null,
    toJson(input.metadata),
    toJson(input.inputSchema),
    toJson(input.expectedOutputSchema),
    ts,
    ts,
  );
  return getDataset(db, id)!;
}

export function listDatasets(db: LangfuseDb): Array<DatasetRow & { item_count: number }> {
  return db
    .prepare(
      `SELECT d.*, (SELECT COUNT(*) FROM dataset_items i WHERE i.dataset_id = d.id) AS item_count
       FROM datasets d
       ORDER BY d.updated_at DESC`,
    )
    .all() as Array<DatasetRow & { item_count: number }>;
}

export function getDataset(db: LangfuseDb, id: string): DatasetRow | null {
  return (db.prepare(`SELECT * FROM datasets WHERE id = ?`).get(id) as DatasetRow) ?? null;
}

export function updateDataset(
  db: LangfuseDb,
  id: string,
  patch: {
    name?: string;
    description?: string | null;
    metadata?: unknown;
    inputSchema?: unknown;
    expectedOutputSchema?: unknown;
  },
): DatasetRow | null {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    args.push(patch.name);
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    args.push(patch.description);
  }
  if (patch.metadata !== undefined) {
    sets.push("metadata = ?");
    args.push(toJson(patch.metadata));
  }
  if (patch.inputSchema !== undefined) {
    sets.push("input_schema = ?");
    args.push(toJson(patch.inputSchema));
  }
  if (patch.expectedOutputSchema !== undefined) {
    sets.push("expected_output_schema = ?");
    args.push(toJson(patch.expectedOutputSchema));
  }
  if (sets.length === 0) return getDataset(db, id);

  sets.push("updated_at = ?");
  args.push(nowMs());
  args.push(id);
  db.prepare(`UPDATE datasets SET ${sets.join(", ")} WHERE id = ?`).run(...(args as never[]));
  return getDataset(db, id);
}

export function deleteDataset(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM datasets WHERE id = ?`).run(id).changes > 0;
}

// ============================================================
// 数据集条目
// ============================================================

export function createDatasetItem(
  db: LangfuseDb,
  input: {
    datasetId: string;
    input?: unknown;
    expectedOutput?: unknown;
    metadata?: unknown;
    status?: string;
    /** 跑这条用例时用哪种记忆模式；不传就是异步（与 agent-core 默认一致） */
    compressionMode?: CompressionMode | string;
    sourceSessionId?: string | null;
    sourceTurnId?: string | null;
  },
): DatasetItemRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO dataset_items
       (id, dataset_id, status, compression_mode, input, expected_output, metadata, source_session_id, source_turn_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.datasetId,
    input.status ?? "ACTIVE",
    normalizeCompressionMode(input.compressionMode),
    toJson(input.input),
    toJson(input.expectedOutput),
    toJson(input.metadata),
    input.sourceSessionId ?? null,
    input.sourceTurnId ?? null,
    ts,
    ts,
  );
  return getDatasetItem(db, id)!;
}

/** 批量导入（CSV 导入用它），单事务保证要么全进要么全不进。 */
export function createManyDatasetItems(
  db: LangfuseDb,
  datasetId: string,
  items: Array<{
    input?: unknown;
    expectedOutput?: unknown;
    metadata?: unknown;
    compressionMode?: CompressionMode | string;
    sourceSessionId?: string | null;
    sourceTurnId?: string | null;
  }>,
): DatasetItemRow[] {
  const tx = db.transaction(() =>
    items.map((it) => createDatasetItem(db, { ...it, datasetId })),
  );
  return tx() as DatasetItemRow[];
}

export function listDatasetItems(
  db: LangfuseDb,
  opts: { datasetId?: string; status?: string; limit?: number; offset?: number } = {},
): DatasetItemRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.datasetId) {
    where.push("dataset_id = ?");
    args.push(opts.datasetId);
  }
  if (opts.status) {
    where.push("status = ?");
    args.push(opts.status);
  }
  const sql = `SELECT * FROM dataset_items
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?`;
  args.push(opts.limit ?? 500, opts.offset ?? 0);
  return db.prepare(sql).all(...(args as never[])) as DatasetItemRow[];
}

export function getDatasetItem(db: LangfuseDb, id: string): DatasetItemRow | null {
  return (db.prepare(`SELECT * FROM dataset_items WHERE id = ?`).get(id) as DatasetItemRow) ?? null;
}

export function updateDatasetItem(
  db: LangfuseDb,
  id: string,
  patch: {
    input?: unknown;
    expectedOutput?: unknown;
    metadata?: unknown;
    status?: string;
    compressionMode?: CompressionMode | string;
  },
): DatasetItemRow | null {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.input !== undefined) {
    sets.push("input = ?");
    args.push(toJson(patch.input));
  }
  if (patch.expectedOutput !== undefined) {
    sets.push("expected_output = ?");
    args.push(toJson(patch.expectedOutput));
  }
  if (patch.metadata !== undefined) {
    sets.push("metadata = ?");
    args.push(toJson(patch.metadata));
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    args.push(patch.status);
  }
  if (patch.compressionMode !== undefined) {
    sets.push("compression_mode = ?");
    args.push(normalizeCompressionMode(patch.compressionMode));
  }
  if (sets.length === 0) return getDatasetItem(db, id);

  sets.push("updated_at = ?");
  args.push(nowMs());
  args.push(id);
  db.prepare(`UPDATE dataset_items SET ${sets.join(", ")} WHERE id = ?`).run(...(args as never[]));
  return getDatasetItem(db, id);
}

export function deleteDatasetItem(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM dataset_items WHERE id = ?`).run(id).changes > 0;
}

/**
 * agent-core 只认这三个值。空值、非法值一律落回 async（与 agent-core 的默认值一致），
 * 大小写与中英文写法都接受 —— CSV 里写"同步"和"sync"是同样常见的用法。
 */
export function normalizeCompressionMode(value: unknown): CompressionMode {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "sync" || v === "同步") return "sync";
  if (v === "manual" || v === "手动") return "manual";
  return "async";
}

/**
 * 批量设置若干条目的记忆模式，返回实际更新的条数。
 *
 * 单独一个函数而不是遍历调 updateDatasetItem：批量改模式是数据集面板的主用法
 * （挑一批长会话统一改成同步模式），逐条准备语句没必要；整个批量包在一个事务里，
 * 避免中途失败留下"改了一半"的状态。
 */
export function setDatasetItemsCompressionMode(
  db: LangfuseDb,
  ids: string[],
  mode: CompressionMode | string,
): number {
  const list = (Array.isArray(ids) ? ids : [])
    .map((id) => String(id ?? "").trim())
    .filter(Boolean);
  if (list.length === 0) return 0;

  const target = normalizeCompressionMode(mode);
  const stmt = db.prepare(
    `UPDATE dataset_items SET compression_mode = ?, updated_at = ? WHERE id = ?`,
  );
  const ts = nowMs();
  const tx = db.transaction(() => {
    let changed = 0;
    for (const id of list) changed += stmt.run(target, ts, id).changes;
    return changed;
  });
  return tx() as number;
}

// ============================================================
// 评测器与版本
// ============================================================

export function createEvaluator(
  db: LangfuseDb,
  input: { name: string; type: EvaluatorType; description?: string | null },
): EvaluatorRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO evaluators (id, name, type, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.name, input.type, input.description ?? null, ts, ts);
  return getEvaluator(db, id)!;
}

export function listEvaluators(db: LangfuseDb): EvaluatorRow[] {
  return db
    .prepare(`SELECT * FROM evaluators ORDER BY updated_at DESC`)
    .all() as EvaluatorRow[];
}

export function getEvaluator(db: LangfuseDb, id: string): EvaluatorRow | null {
  return (db.prepare(`SELECT * FROM evaluators WHERE id = ?`).get(id) as EvaluatorRow) ?? null;
}

export function updateEvaluator(
  db: LangfuseDb,
  id: string,
  patch: { name?: string; type?: EvaluatorType; description?: string | null },
): EvaluatorRow | null {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    args.push(patch.name);
  }
  if (patch.type !== undefined) {
    sets.push("type = ?");
    args.push(patch.type);
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    args.push(patch.description);
  }
  if (sets.length === 0) return getEvaluator(db, id);

  sets.push("updated_at = ?");
  args.push(nowMs());
  args.push(id);
  db.prepare(`UPDATE evaluators SET ${sets.join(", ")} WHERE id = ?`).run(...(args as never[]));
  return getEvaluator(db, id);
}

export function deleteEvaluator(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM evaluators WHERE id = ?`).run(id).changes > 0;
}

/**
 * 追加一个评测器版本。version 由「当前最大版本 + 1」决定，同事务内读取以保证唯一。
 */
export function createEvaluatorVersion(
  db: LangfuseDb,
  input: {
    evaluatorId: string;
    promptMessages?: PromptMessage[] | null;
    outputDefinition?: OutputDefinition | null;
    model?: string | null;
    provider?: string | null;
    modelParams?: unknown;
    ruleConfig?: RuleConfig | null;
    variableMapping?: VariableMapping[] | null;
  },
): EvaluatorVersionRow {
  const ts = nowMs();
  const id = genId();
  const tx = db.transaction(() => {
    const row = db
      .prepare(`SELECT COALESCE(MAX(version), 0) AS v FROM evaluator_versions WHERE evaluator_id = ?`)
      .get(input.evaluatorId) as { v: number };
    db.prepare(
      `INSERT INTO evaluator_versions
         (id, evaluator_id, version, prompt_messages, output_definition, model, provider, model_params, rule_config, variable_mapping, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.evaluatorId,
      row.v + 1,
      toJson(input.promptMessages),
      toJson(input.outputDefinition),
      input.model ?? null,
      input.provider ?? null,
      toJson(input.modelParams),
      toJson(input.ruleConfig),
      toJson(input.variableMapping),
      ts,
    );
  });
  tx();
  return getEvaluatorVersion(db, id)!;
}

export function getEvaluatorVersion(db: LangfuseDb, id: string): EvaluatorVersionRow | null {
  return (
    (db.prepare(`SELECT * FROM evaluator_versions WHERE id = ?`).get(id) as EvaluatorVersionRow) ??
    null
  );
}

export function listEvaluatorVersions(
  db: LangfuseDb,
  evaluatorId: string,
): EvaluatorVersionRow[] {
  return db
    .prepare(`SELECT * FROM evaluator_versions WHERE evaluator_id = ? ORDER BY version DESC`)
    .all(evaluatorId) as EvaluatorVersionRow[];
}

/** 执行时总取最新版本 —— 与 Langfuse 的行为一致。 */
export function getLatestEvaluatorVersion(
  db: LangfuseDb,
  evaluatorId: string,
): EvaluatorVersionRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM evaluator_versions WHERE evaluator_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(evaluatorId) as EvaluatorVersionRow) ?? null
  );
}

/** 供 UI 一次性拿到「评测器 + 最新版本 + 版本数」。 */
export type EvaluatorWithLatest = EvaluatorRow & {
  latest: EvaluatorVersionRow | null;
  version_count: number;
};

export function listEvaluatorsWithLatest(db: LangfuseDb): EvaluatorWithLatest[] {
  const evaluators = listEvaluators(db);
  const stmt = db.prepare(
    `SELECT * FROM evaluator_versions WHERE evaluator_id = ? ORDER BY version DESC LIMIT 1`,
  );
  const countStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM evaluator_versions WHERE evaluator_id = ?`,
  );
  return evaluators.map((e) => ({
    ...e,
    latest: (stmt.get(e.id) as EvaluatorVersionRow) ?? null,
    version_count: (countStmt.get(e.id) as { c: number }).c,
  }));
}

// ============================================================
// 评测规则与关联
// ============================================================

export function createEvaluationRule(
  db: LangfuseDb,
  input: {
    name: string;
    targetObject: string;
    filter?: unknown;
    sampling?: number;
    delay?: number;
    status?: string;
  },
): EvaluationRuleRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO evaluation_rules (id, name, status, target_object, filter, sampling, delay, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name,
    input.status ?? "ACTIVE",
    input.targetObject,
    toJson(input.filter),
    input.sampling ?? 1,
    input.delay ?? 0,
    ts,
    ts,
  );
  return getEvaluationRule(db, id)!;
}

export function listEvaluationRules(db: LangfuseDb): EvaluationRuleRow[] {
  return db
    .prepare(`SELECT * FROM evaluation_rules ORDER BY updated_at DESC`)
    .all() as EvaluationRuleRow[];
}

export function getEvaluationRule(db: LangfuseDb, id: string): EvaluationRuleRow | null {
  return (
    (db.prepare(`SELECT * FROM evaluation_rules WHERE id = ?`).get(id) as EvaluationRuleRow) ?? null
  );
}

export function updateEvaluationRule(
  db: LangfuseDb,
  id: string,
  patch: {
    name?: string;
    status?: string;
    targetObject?: string;
    filter?: unknown;
    sampling?: number;
    delay?: number;
  },
): EvaluationRuleRow | null {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    args.push(patch.name);
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    args.push(patch.status);
  }
  if (patch.targetObject !== undefined) {
    sets.push("target_object = ?");
    args.push(patch.targetObject);
  }
  if (patch.filter !== undefined) {
    sets.push("filter = ?");
    args.push(toJson(patch.filter));
  }
  if (patch.sampling !== undefined) {
    sets.push("sampling = ?");
    args.push(patch.sampling);
  }
  if (patch.delay !== undefined) {
    sets.push("delay = ?");
    args.push(patch.delay);
  }
  if (sets.length === 0) return getEvaluationRule(db, id);

  sets.push("updated_at = ?");
  args.push(nowMs());
  args.push(id);
  db.prepare(`UPDATE evaluation_rules SET ${sets.join(", ")} WHERE id = ?`).run(
    ...(args as never[]),
  );
  return getEvaluationRule(db, id);
}

export function deleteEvaluationRule(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM evaluation_rules WHERE id = ?`).run(id).changes > 0;
}

/** 给规则挂一个评测器（幂等：同一对重复挂载会更新变量映射而非报错）。 */
export function assignEvaluatorToRule(
  db: LangfuseDb,
  ruleId: string,
  evaluatorId: string,
  variableMapping?: VariableMapping[] | null,
): EvaluationRuleAssignmentRow {
  const ts = nowMs();
  const existing = db
    .prepare(
      `SELECT * FROM evaluation_rule_assignments WHERE rule_id = ? AND evaluator_id = ?`,
    )
    .get(ruleId, evaluatorId) as EvaluationRuleAssignmentRow | undefined;
  if (existing) {
    db.prepare(`UPDATE evaluation_rule_assignments SET variable_mapping = ? WHERE id = ?`).run(
      toJson(variableMapping),
      existing.id,
    );
    return { ...existing, variable_mapping: toJson(variableMapping) };
  }
  const id = genId();
  db.prepare(
    `INSERT INTO evaluation_rule_assignments (id, rule_id, evaluator_id, variable_mapping, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, ruleId, evaluatorId, toJson(variableMapping), ts);
  return db
    .prepare(`SELECT * FROM evaluation_rule_assignments WHERE id = ?`)
    .get(id) as EvaluationRuleAssignmentRow;
}

export function unassignEvaluatorFromRule(
  db: LangfuseDb,
  ruleId: string,
  evaluatorId: string,
): boolean {
  return (
    db
      .prepare(`DELETE FROM evaluation_rule_assignments WHERE rule_id = ? AND evaluator_id = ?`)
      .run(ruleId, evaluatorId).changes > 0
  );
}

export function listRuleAssignments(
  db: LangfuseDb,
  ruleId: string,
): EvaluationRuleAssignmentRow[] {
  return db
    .prepare(`SELECT * FROM evaluation_rule_assignments WHERE rule_id = ? ORDER BY created_at`)
    .all(ruleId) as EvaluationRuleAssignmentRow[];
}

/** 供 UI 一次性拿到「规则 + 关联的评测器」。 */
export type RuleWithEvaluators = EvaluationRuleRow & {
  evaluators: Array<EvaluationRuleAssignmentRow & { evaluator_name: string; evaluator_type: EvaluatorType }>;
};

export function listRulesWithEvaluators(db: LangfuseDb): RuleWithEvaluators[] {
  const rules = listEvaluationRules(db);
  const stmt = db.prepare(
    `SELECT a.*, e.name AS evaluator_name, e.type AS evaluator_type
     FROM evaluation_rule_assignments a
     JOIN evaluators e ON e.id = a.evaluator_id
     WHERE a.rule_id = ?
     ORDER BY a.created_at`,
  );
  return rules.map((r) => ({
    ...r,
    evaluators: stmt.all(r.id) as RuleWithEvaluators["evaluators"],
  }));
}

// ============================================================
// 任务（runs，用这个词同时表示"跑一次会话"和"跑一轮评测"）
// ============================================================

export function createRun(
  db: LangfuseDb,
  input: {
    kind: RunKind;
    /** 评测记录的名字（kind='EVAL' 用） */
    name?: string | null;
    workspaceRoot?: string | null;
    sessionId?: string | null;
    sessionSetId?: string | null;
    datasetId?: string | null;
    datasetItemId?: string | null;
    ruleId?: string | null;
    config?: unknown;
    prompt?: string | null;
    status?: RunStatus;
    parentRunId?: string | null;
  },
): RunRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO runs
       (id, kind, status, name, parent_run_id, session_set_id, workspace_root, session_id, dataset_id, dataset_item_id, rule_id, config_json, prompt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.kind,
    input.status ?? "PENDING",
    input.name ?? null,
    input.parentRunId ?? null,
    input.sessionSetId ?? null,
    input.workspaceRoot ?? null,
    input.sessionId ?? null,
    input.datasetId ?? null,
    input.datasetItemId ?? null,
    input.ruleId ?? null,
    toJson(input.config),
    input.prompt ?? null,
    ts,
    ts,
  );
  return getRun(db, id)!;
}

/**
 * 重跑：克隆一次执行作为新会话，parent_run_id 指向原执行以保留血缘。
 * 复制的是"怎么跑"（配置、提示词、目标）与归属的会话集，不复制"跑出了什么"
 * （状态、耗时、错误）。归属必须跟着复制：否则在某个集里点重跑，新会话会掉进
 * 「未归类」—— 用户以为还在原来那件事里，实际已经跑散了。
 */
export function rerunRun(db: LangfuseDb, runId: string): RunRow | null {
  const src = getRun(db, runId);
  if (!src) return null;
  return createRun(db, {
    kind: src.kind,
    workspaceRoot: src.workspace_root,
    sessionId: src.session_id,
    sessionSetId: src.session_set_id,
    datasetId: src.dataset_id,
    // 来源条目也要跟着克隆：否则克隆出来的会话在评测时拿不到期望输出
    datasetItemId: src.dataset_item_id,
    ruleId: src.rule_id,
    config: fromJson<unknown>(src.config_json, null),
    prompt: src.prompt,
    status: "PENDING",
    parentRunId: src.id,
  });
}

export function listRuns(
  db: LangfuseDb,
  opts: {
    status?: RunStatus;
    kind?: RunKind;
    sessionId?: string;
    sessionSetId?: string;
    /** true 时只列未归入任何会话集的执行（历史遗留） */
    unassigned?: boolean;
    limit?: number;
  } = {},
): RunRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.status) {
    where.push("status = ?");
    args.push(opts.status);
  }
  if (opts.kind) {
    where.push("kind = ?");
    args.push(opts.kind);
  }
  if (opts.sessionId) {
    where.push("session_id = ?");
    args.push(opts.sessionId);
  }
  if (opts.sessionSetId) {
    where.push("session_set_id = ?");
    args.push(opts.sessionSetId);
  }
  if (opts.unassigned) {
    where.push("session_set_id IS NULL");
  }
  args.push(opts.limit ?? 200);
  return db
    .prepare(
      `SELECT * FROM runs
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(...(args as never[])) as RunRow[];
}

export function getRun(db: LangfuseDb, id: string): RunRow | null {
  return (db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as RunRow) ?? null;
}

// ============================================================
// 会话集（控制台里"任务"的位置）
// ============================================================

export function createSessionSet(
  db: LangfuseDb,
  input: {
    name: string;
    description?: string | null;
    datasetId?: string | null;
    workspaceRoot?: string | null;
    config?: unknown;
  },
): SessionSetRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO session_sets (id, name, description, dataset_id, workspace_root, config_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name,
    input.description ?? null,
    input.datasetId ?? null,
    input.workspaceRoot ?? null,
    toJson(input.config),
    ts,
    ts,
  );
  return getSessionSet(db, id)!;
}

export function getSessionSet(db: LangfuseDb, id: string): SessionSetRow | null {
  return (db.prepare(`SELECT * FROM session_sets WHERE id = ?`).get(id) as SessionSetRow) ?? null;
}

export function updateSessionSet(
  db: LangfuseDb,
  id: string,
  patch: {
    name?: string;
    description?: string | null;
    datasetId?: string | null;
    workspaceRoot?: string | null;
    config?: unknown;
  },
): SessionSetRow | null {
  const cur = getSessionSet(db, id);
  if (!cur) return null;
  db.prepare(
    `UPDATE session_sets SET name = ?, description = ?, dataset_id = ?, workspace_root = ?, config_json = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? cur.name,
    patch.description !== undefined ? patch.description : cur.description,
    patch.datasetId !== undefined ? patch.datasetId : cur.dataset_id,
    patch.workspaceRoot !== undefined ? patch.workspaceRoot : cur.workspace_root,
    patch.config !== undefined ? toJson(patch.config) : cur.config_json,
    nowMs(),
    id,
  );
  return getSessionSet(db, id);
}

/**
 * 删除会话集。
 * 集里的会话（runs 行）不删，只把 session_set_id 置空 —— 它们会回到「未归类」，
 * 那里仍然能看到、能重新归入别的集。删掉集连会话一起删是另一种取舍，
 * 但那种"点一下少了几十条记录"的操作不该没有撤销余地。
 */
export function deleteSessionSet(db: LangfuseDb, id: string): boolean {
  const tx = db.transaction(() => {
    db.prepare(`UPDATE runs SET session_set_id = NULL, updated_at = ? WHERE session_set_id = ?`).run(
      nowMs(),
      id,
    );
    return db.prepare(`DELETE FROM session_sets WHERE id = ?`).run(id).changes > 0;
  });
  return tx();
}

export type SessionSetWithCounts = SessionSetRow & {
  /** 来源数据集的名字（同一数据集可以跑出多组集，列表里靠它和时间区分） */
  dataset_name: string | null;
  member_count: number;
  completed_count: number;
  failed_count: number;
  running_count: number;
  /** 集里各会话最近一次评分的时间，null 表示还没评过 */
  last_scored_at: number | null;
  /** 这个集被评测过几次（评测记录条数） */
  evaluation_count: number;
};

/** 会话集列表（带成员状态计数），供列表页直接渲染 */
export function listSessionSets(db: LangfuseDb): SessionSetWithCounts[] {
  const rows = db
    .prepare(
      `SELECT s.*, d.name AS dataset_name
       FROM session_sets s LEFT JOIN datasets d ON d.id = s.dataset_id
       ORDER BY s.updated_at DESC`,
    )
    .all() as Array<SessionSetRow & { dataset_name: string | null }>;

  const countStmt = db.prepare(
    `SELECT
       COUNT(*) AS member_count,
       SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_count,
       SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
       SUM(CASE WHEN status IN ('PENDING','RUNNING') THEN 1 ELSE 0 END) AS running_count
     FROM runs WHERE session_set_id = ? AND kind = 'SESSION'`,
  );
  // 评分是按 session_id 落的（一次评测的分都挂在被评的那个会话上，run_id 指向评测记录），
  // 所以这里要 join runs 才能把"这个集有没有评过"算出来。
  const scoreStmt = db.prepare(
    `SELECT MAX(s.timestamp) AS last_scored_at
     FROM scores s
     WHERE s.session_id IN (
       SELECT session_id FROM runs
       WHERE session_set_id = ? AND kind = 'SESSION' AND session_id IS NOT NULL
     )`,
  );
  const evalStmt = db.prepare(
    `SELECT COUNT(*) AS n FROM runs WHERE session_set_id = ? AND kind = 'EVAL'`,
  );

  return rows.map((r) => {
    const c = countStmt.get(r.id) as {
      member_count: number;
      completed_count: number | null;
      failed_count: number | null;
      running_count: number | null;
    };
    const s = scoreStmt.get(r.id) as { last_scored_at: number | null };
    const e = evalStmt.get(r.id) as { n: number };
    return {
      ...r,
      member_count: c?.member_count ?? 0,
      completed_count: c?.completed_count ?? 0,
      failed_count: c?.failed_count ?? 0,
      running_count: c?.running_count ?? 0,
      last_scored_at: s?.last_scored_at ?? null,
      evaluation_count: e?.n ?? 0,
    };
  });
}

/** 每个数据集被跑成了多少组会话集（数据集列表上那个「已跑 N 组」） */
export function countSessionSetsByDataset(db: LangfuseDb): Record<string, number> {
  const rows = db
    .prepare(
      `SELECT dataset_id, COUNT(*) AS n FROM session_sets
       WHERE dataset_id IS NOT NULL GROUP BY dataset_id`,
    )
    .all() as Array<{ dataset_id: string; n: number }>;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.dataset_id] = r.n;
  return out;
}

/** 把若干条执行归入会话集（或从集里移出，传 null） */
export function assignRunsToSessionSet(
  db: LangfuseDb,
  runIds: string[],
  sessionSetId: string | null,
): number {
  if (runIds.length === 0) return 0;
  const stmt = db.prepare(`UPDATE runs SET session_set_id = ?, updated_at = ? WHERE id = ?`);
  const ts = nowMs();
  const tx = db.transaction(() => {
    let n = 0;
    for (const id of runIds) n += stmt.run(sessionSetId, ts, id).changes;
    return n;
  });
  return tx();
}

/** 会话集里的成员（按时间正序，和对话发生的顺序一致） */
export function listSessionSetMembers(db: LangfuseDb, sessionSetId: string): RunRow[] {
  return db
    .prepare(
      `SELECT * FROM runs
       WHERE session_set_id = ? AND kind = 'SESSION'
       ORDER BY created_at ASC`,
    )
    .all(sessionSetId) as RunRow[];
}

/**
 * 把集里失败的会话重新置为待执行，供"重跑失败的 M 个"使用。
 *
 * 为什么需要这一步：队列只领 PENDING 的行。失败过的行状态是 FAILED，
 * 直接排队会一条都领不到 —— 用户点了"重跑"却什么都没发生，比报错更糟。
 * 同时清掉上次的 error / 耗时，否则界面上会残留上一次的失败信息。
 */
export function resetFailedRunsToPending(db: LangfuseDb, sessionSetId: string): number {
  return db
    .prepare(
      `UPDATE runs
       SET status = 'PENDING', error = NULL, started_at = NULL, ended_at = NULL, updated_at = ?
       WHERE session_set_id = ? AND kind = 'SESSION' AND status IN ('FAILED','CANCELLED')`,
    )
    .run(nowMs(), sessionSetId).changes;
}

/** 未归类的历史执行（会话集还没上线之前跑出来的那些），按时间倒序 */
export function listUnassignedRuns(db: LangfuseDb, limit = 500): RunRow[] {
  return db
    .prepare(
      `SELECT * FROM runs
       WHERE kind = 'SESSION' AND session_set_id IS NULL
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(limit) as RunRow[];
}

/** 未归类的执行有多少条（列表页要显示一个数字，不必把行都拉回来） */
export function countUnassignedRuns(db: LangfuseDb): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM runs WHERE kind = 'SESSION' AND session_set_id IS NULL`)
    .get() as { n: number } | undefined;
  return row?.n ?? 0;
}

/**
 * 评测记录（`kind='EVAL'` 的 runs 行）。
 *
 * 每一次评测都是一条独立记录，带名字、绑定一个会话集、有开始/结束时间与分数统计。
 * 这与"会话"共用一张表是因为分数表按 `run_id` 归属（`scores.run_id`），
 * 沿用同一套写入与聚合路径，不必再造一套评分表。
 */
export type EvaluationRow = RunRow & {
  session_set_name: string | null;
  /** 这次评测写入了多少条分数 */
  score_count: number;
  /** 这次评测产出的分数名（列表里一眼看出评了什么） */
  score_names: string[];
};

/**
 * 列出评测记录。默认按时间倒序 —— 用户关心的一般是"最近这次评得怎么样"。
 *
 * 分数统计用一次 GROUP BY 拉全表再在内存里分发，而不是每条记录查一次：
 * 评测记录可能有几十上百条，N 次小查询不如一次聚合。
 */
export function listEvaluations(
  db: LangfuseDb,
  opts: { sessionSetId?: string; limit?: number } = {},
): EvaluationRow[] {
  const where = ["r.kind = 'EVAL'"];
  const args: unknown[] = [];
  if (opts.sessionSetId) {
    where.push("r.session_set_id = ?");
    args.push(opts.sessionSetId);
  }
  args.push(opts.limit ?? 100);

  const rows = db
    .prepare(
      `SELECT r.*, s.name AS session_set_name
       FROM runs r LEFT JOIN session_sets s ON s.id = r.session_set_id
       WHERE ${where.join(" AND ")}
       ORDER BY r.created_at DESC
       LIMIT ?`,
    )
    .all(...(args as never[])) as Array<RunRow & { session_set_name: string | null }>;

  const stats = db
    .prepare(
      `SELECT run_id, COUNT(*) AS n, GROUP_CONCAT(DISTINCT name) AS names
       FROM scores WHERE run_id IS NOT NULL GROUP BY run_id`,
    )
    .all() as Array<{ run_id: string; n: number; names: string | null }>;
  const statMap = new Map(stats.map((s) => [s.run_id, s]));

  return rows.map((r) => {
    const st = statMap.get(r.id);
    return {
      ...r,
      score_count: st?.n ?? 0,
      score_names: st?.names ? String(st.names).split(",").filter(Boolean) : [],
    };
  });
}

export function getEvaluation(db: LangfuseDb, id: string): EvaluationRow | null {
  return listEvaluations(db, { limit: 1000 }).find((e) => e.id === id) ?? null;
}

/**
 * 删除一条评测记录：**先删它的分数再删记录**。
 *
 * scores.run_id 是 ON DELETE SET NULL，直接删记录会留下一批 run_id 为空的孤儿分数 ——
 * 它们不再属于任何评测，却仍然会被按会话聚合的视图算进去，等于污染结论。
 */
export function deleteEvaluation(db: LangfuseDb, id: string): boolean {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM scores WHERE run_id = ?`).run(id);
    return db.prepare(`DELETE FROM runs WHERE id = ?`).run(id).changes > 0;
  });
  return tx();
}

// ============================================================
// 提示词版本库
// ============================================================

export type PromptVersionRow = {
  id: string;
  /** 槽位：`system.main` / `tool.Bash` / ... */
  slot: string;
  name: string;
  content: string;
  note: string | null;
  active_in_console: number;
  pushed_to_udash: number;
  created_at: number;
  updated_at: number;
};

/** 槽位目录（有哪些 key、叫什么、默认文本）由渲染层的 PROMPT_DEFS 提供，这里只管版本 */
export function listPromptVersions(db: LangfuseDb, slot?: string): PromptVersionRow[] {
  const rows = slot
    ? db
        .prepare(
          `SELECT * FROM prompt_versions WHERE slot = ? ORDER BY created_at DESC`,
        )
        .all(slot)
    : db.prepare(`SELECT * FROM prompt_versions ORDER BY slot, created_at DESC`).all();
  return rows as PromptVersionRow[];
}

export function createPromptVersion(
  db: LangfuseDb,
  input: { slot: string; name: string; content: string; note?: string | null },
): PromptVersionRow {
  const ts = nowMs();
  const id = genId();
  db.prepare(
    `INSERT INTO prompt_versions (id, slot, name, content, note, active_in_console, pushed_to_udash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`,
  ).run(id, input.slot, input.name, input.content, input.note ?? null, ts, ts);
  return db.prepare(`SELECT * FROM prompt_versions WHERE id = ?`).get(id) as PromptVersionRow;
}

export function updatePromptVersion(
  db: LangfuseDb,
  id: string,
  patch: { name?: string; content?: string; note?: string | null },
): PromptVersionRow | null {
  const cur = db.prepare(`SELECT * FROM prompt_versions WHERE id = ?`).get(id) as
    | PromptVersionRow
    | undefined;
  if (!cur) return null;
  db.prepare(
    `UPDATE prompt_versions SET name = ?, content = ?, note = ?, updated_at = ? WHERE id = ?`,
  ).run(
    patch.name ?? cur.name,
    patch.content ?? cur.content,
    patch.note !== undefined ? patch.note : cur.note,
    nowMs(),
    id,
  );
  return db.prepare(`SELECT * FROM prompt_versions WHERE id = ?`).get(id) as PromptVersionRow;
}

export function deletePromptVersion(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM prompt_versions WHERE id = ?`).run(id).changes > 0;
}

/**
 * 设置激活标记。**同一槽位内互斥**：置 1 时把该槽位其它行的同一个标记清 0。
 *
 * 互斥是必须的而不是可选的美化：同一个槽位同时"激活两版"没有语义，
 * 运行时只能取其中一版，留着两个 1 只会让人以为它是叠加生效的。
 */
export function setPromptVersionActive(
  db: LangfuseDb,
  id: string,
  target: "console" | "udash",
  active: boolean,
): PromptVersionRow | null {
  const cur = db.prepare(`SELECT * FROM prompt_versions WHERE id = ?`).get(id) as
    | PromptVersionRow
    | undefined;
  if (!cur) return null;
  const column = target === "console" ? "active_in_console" : "pushed_to_udash";
  const tx = db.transaction(() => {
    if (active) {
      db.prepare(
        `UPDATE prompt_versions SET ${column} = 0, updated_at = ? WHERE slot = ? AND id != ?`,
      ).run(nowMs(), cur.slot, id);
    }
    db.prepare(`UPDATE prompt_versions SET ${column} = ?, updated_at = ? WHERE id = ?`).run(
      active ? 1 : 0,
      nowMs(),
      id,
    );
  });
  tx();
  return db.prepare(`SELECT * FROM prompt_versions WHERE id = ?`).get(id) as PromptVersionRow;
}

/** 控制台当前激活的所有版本：slot → 文本，跑会话时按调用传给 agent-core */
export function activeConsolePromptOverrides(db: LangfuseDb): Record<string, string> {
  const rows = db
    .prepare(`SELECT slot, content FROM prompt_versions WHERE active_in_console = 1`)
    .all() as Array<{ slot: string; content: string }>;
  const out: Record<string, string> = {};
  for (const r of rows) out[r.slot] = r.content;
  return out;
}

export function updateRun(
  db: LangfuseDb,
  id: string,
  patch: {
    status?: RunStatus;
    sessionId?: string | null;
    error?: string | null;
    startedAt?: number | null;
    endedAt?: number | null;
    config?: unknown;
  },
): RunRow | null {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.status !== undefined) {
    sets.push("status = ?");
    args.push(patch.status);
  }
  if (patch.sessionId !== undefined) {
    sets.push("session_id = ?");
    args.push(patch.sessionId);
  }
  if (patch.error !== undefined) {
    sets.push("error = ?");
    args.push(patch.error);
  }
  if (patch.startedAt !== undefined) {
    sets.push("started_at = ?");
    args.push(patch.startedAt);
  }
  if (patch.endedAt !== undefined) {
    sets.push("ended_at = ?");
    args.push(patch.endedAt);
  }
  if (patch.config !== undefined) {
    sets.push("config_json = ?");
    args.push(toJson(patch.config));
  }
  if (sets.length === 0) return getRun(db, id);

  sets.push("updated_at = ?");
  args.push(nowMs());
  args.push(id);
  db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...(args as never[]));
  return getRun(db, id);
}

export function deleteRun(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM runs WHERE id = ?`).run(id).changes > 0;
}

/** 取队列里最早的一个待执行任务（FIFO），供串行执行器轮询。 */
export function claimNextPendingRun(
  db: LangfuseDb,
  opts: { sessionSetId?: string | null; unassigned?: boolean } = {},
): RunRow | null {
  const tx = db.transaction(() => {
    // 用 rowid 做 tiebreaker：created_at 是毫秒精度，同一毫秒创建的多条任务
    // 若只按 created_at 排序，顺序由存储引擎决定，队列就不是严格 FIFO。
    //
    // 可以按会话集收窄：面板上的"执行本集还没跑的会话"要的是这个集里的，
    // 而不是把别的集里排队的会话也一起领走（那样点一下 A 集会把 B 集的活干了）。
    const where = ["status = 'PENDING'", "kind = 'SESSION'"];
    const args: unknown[] = [];
    if (opts.unassigned) {
      where.push("session_set_id IS NULL");
    } else if (opts.sessionSetId) {
      where.push("session_set_id = ?");
      args.push(opts.sessionSetId);
    }
    const row = db
      .prepare(
        `SELECT id FROM runs WHERE ${where.join(" AND ")} ORDER BY created_at, rowid LIMIT 1`,
      )
      .get(...(args as never[])) as { id: string } | undefined;
    if (!row) return null;
    const ts = nowMs();
    db.prepare(`UPDATE runs SET status = 'RUNNING', started_at = ?, updated_at = ? WHERE id = ?`).run(
      ts,
      ts,
      row.id,
    );
    // 返回更新后的行。若直接返回上面那条 SELECT 的结果，调用方拿到的 status 会是
    // 过期的 'PENDING'，队列状态与实际落库状态不一致。
    return db.prepare(`SELECT * FROM runs WHERE id = ?`).get(row.id) as RunRow;
  });
  return tx() as RunRow | null;
}

// ============================================================
// 评分
// ============================================================

/**
 * 写入或更新一条评分。
 *
 * id 由调用方提供（约定用 uuid v5 从 `runId + scoreName + 序号` 派生），因此重跑
 * 同一任务会命中主键冲突并走 UPDATE，不会产生重复分 —— 这是幂等的关键。
 */
export function upsertScore(
  db: LangfuseDb,
  input: {
    id: string;
    runId?: string | null;
    sessionId?: string | null;
    traceId?: string | null;
    observationId?: string | null;
    datasetItemId?: string | null;
    name: string;
    value?: number | null;
    stringValue?: string | null;
    dataType: ScoreDataType;
    source?: ScoreSource;
    comment?: string | null;
    metadata?: unknown;
    evaluatorId?: string | null;
    evaluationRuleId?: string | null;
    timestamp?: number;
  },
): ScoreRow {
  const ts = nowMs();
  db.prepare(
    `INSERT INTO scores
       (id, run_id, session_id, trace_id, observation_id, dataset_item_id, name, value, string_value,
        data_type, source, comment, metadata, evaluator_id, evaluation_rule_id, timestamp, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       value = excluded.value,
       string_value = excluded.string_value,
       comment = excluded.comment,
       metadata = excluded.metadata,
       timestamp = excluded.timestamp`,
  ).run(
    input.id,
    input.runId ?? null,
    input.sessionId ?? null,
    input.traceId ?? null,
    input.observationId ?? null,
    input.datasetItemId ?? null,
    input.name,
    input.value ?? null,
    input.stringValue ?? null,
    input.dataType,
    input.source ?? "EVAL",
    input.comment ?? null,
    toJson(input.metadata),
    input.evaluatorId ?? null,
    input.evaluationRuleId ?? null,
    input.timestamp ?? ts,
    ts,
  );
  return db.prepare(`SELECT * FROM scores WHERE id = ?`).get(input.id) as ScoreRow;
}

/**
 * 把「按会话集筛选」翻译成 SQL 条件。
 *
 * 评分是按 session_id 落的 —— 一次整集评测只产生一条 runs 记录（评测批次），
 * 所有分挂在被评的那个会话上，所以"哪些分属于这个集"要顺着
 * runs.session_set_id → runs.session_id 反查回来。
 */
function applySessionSetFilter(
  where: string[],
  args: unknown[],
  opts: { sessionSetId?: string; unassigned?: boolean },
): void {
  if (opts.sessionSetId) {
    where.push(
      `session_id IN (SELECT session_id FROM runs
                      WHERE session_set_id = ? AND kind = 'SESSION' AND session_id IS NOT NULL)`,
    );
    args.push(opts.sessionSetId);
  } else if (opts.unassigned) {
    where.push(
      `session_id IN (SELECT session_id FROM runs
                      WHERE session_set_id IS NULL AND kind = 'SESSION' AND session_id IS NOT NULL)`,
    );
  }
}

export function listScores(
  db: LangfuseDb,
  opts: {
    runId?: string;
    sessionId?: string;
    sessionSetId?: string;
    unassigned?: boolean;
    traceId?: string;
    name?: string;
    evaluatorId?: string;
    limit?: number;
  } = {},
): ScoreRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.runId) {
    where.push("run_id = ?");
    args.push(opts.runId);
  }
  if (opts.sessionId) {
    where.push("session_id = ?");
    args.push(opts.sessionId);
  } else {
    applySessionSetFilter(where, args, opts);
  }
  if (opts.traceId) {
    where.push("trace_id = ?");
    args.push(opts.traceId);
  }
  if (opts.name) {
    where.push("name = ?");
    args.push(opts.name);
  }
  if (opts.evaluatorId) {
    where.push("evaluator_id = ?");
    args.push(opts.evaluatorId);
  }
  args.push(opts.limit ?? 1000);
  return db
    .prepare(
      `SELECT * FROM scores
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY timestamp DESC
       LIMIT ?`,
    )
    .all(...(args as never[])) as ScoreRow[];
}

export function deleteScore(db: LangfuseDb, id: string): boolean {
  return db.prepare(`DELETE FROM scores WHERE id = ?`).run(id).changes > 0;
}

/** 清掉某次执行产出的全部分，重跑前调用可避免旧分残留。 */
export function deleteScoresByRun(db: LangfuseDb, runId: string): number {
  return db.prepare(`DELETE FROM scores WHERE run_id = ?`).run(runId).changes;
}

/** 按分数名聚合，供评测结果视图画分布。 */
export type ScoreAggregateRow = {
  name: string;
  data_type: ScoreDataType;
  count: number;
  avg_value: number | null;
  min_value: number | null;
  max_value: number | null;
};

export function aggregateScores(
  db: LangfuseDb,
  opts: {
    evaluatorId?: string;
    sessionId?: string;
    sessionSetId?: string;
    unassigned?: boolean;
    runId?: string;
  } = {},
): ScoreAggregateRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.evaluatorId) {
    where.push("evaluator_id = ?");
    args.push(opts.evaluatorId);
  }
  if (opts.sessionId) {
    where.push("session_id = ?");
    args.push(opts.sessionId);
  } else {
    applySessionSetFilter(where, args, opts);
  }
  if (opts.runId) {
    where.push("run_id = ?");
    args.push(opts.runId);
  }
  return db
    .prepare(
      `SELECT name, data_type, COUNT(*) AS count,
              AVG(value) AS avg_value, MIN(value) AS min_value, MAX(value) AS max_value
       FROM scores
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       GROUP BY name, data_type
       ORDER BY count DESC`,
    )
    .all(...(args as never[])) as ScoreAggregateRow[];
}

/** 分类分的取值分布（每个类别各多少条），供饼图/条形图。 */
export type ScoreCategoryCount = { name: string; string_value: string | null; count: number };

export function aggregateCategoricalScores(
  db: LangfuseDb,
  opts: {
    evaluatorId?: string;
    sessionId?: string;
    sessionSetId?: string;
    unassigned?: boolean;
    /** 只看某一次评测（评测记录）产出的分类分 */
    runId?: string;
  } = {},
): ScoreCategoryCount[] {
  const where: string[] = ["data_type = 'CATEGORICAL'"];
  const args: unknown[] = [];
  if (opts.evaluatorId) {
    where.push("evaluator_id = ?");
    args.push(opts.evaluatorId);
  }
  if (opts.runId) {
    where.push("run_id = ?");
    args.push(opts.runId);
  }
  if (opts.sessionId) {
    where.push("session_id = ?");
    args.push(opts.sessionId);
  } else {
    applySessionSetFilter(where, args, opts);
  }
  return db
    .prepare(
      `SELECT name, string_value, COUNT(*) AS count
       FROM scores
       WHERE ${where.join(" AND ")}
       GROUP BY name, string_value
       ORDER BY count DESC`,
    )
    .all(...(args as never[])) as ScoreCategoryCount[];
}

// ============================================================
// 追踪：写入
// ============================================================

export type TraceInput = {
  id: string;
  sessionId: string;
  workspaceRoot?: string | null;
  name?: string | null;
  timestamp: number;
  input?: unknown;
  output?: unknown;
  metadata?: unknown;
};

export type ObservationInput = {
  id: string;
  traceId: string;
  parentObservationId?: string | null;
  type: ObservationType;
  name?: string | null;
  level?: ObservationLevel;
  statusMessage?: string | null;
  startTime: number;
  endTime?: number | null;
  completionStartTime?: number | null;
  model?: string | null;
  modelParameters?: unknown;
  input?: unknown;
  output?: unknown;
  metadata?: unknown;
  usageDetails?: Record<string, number> | null;
  costDetails?: Record<string, number> | null;
  inputUsage?: number | null;
  outputUsage?: number | null;
  totalUsage?: number | null;
  inputCost?: number | null;
  outputCost?: number | null;
  totalCost?: number | null;
  toolDefinitions?: unknown;
  toolCalls?: unknown;
  toolCallNames?: string[] | null;
};

/**
 * 一次 turn 的批量落库：一个 trace + 它的全部 observations。
 *
 * 之所以做批量入口而不是逐个 insert：agent-core 每产生一个 span 就发一次 host RPC
 * 会带来大量小请求，这里约定「turn 结束时一次提交」，既减少 RPC 也天然成事务。
 * 用 INSERT ... ON CONFLICT DO UPDATE 保证同一 turn 重复提交是幂等的。
 */
export function upsertTraceWithObservations(
  db: LangfuseDb,
  trace: TraceInput,
  observations: ObservationInput[],
): void {
  const ts = nowMs();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO traces (id, session_id, workspace_root, name, timestamp, input, output, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         session_id = excluded.session_id,
         workspace_root = excluded.workspace_root,
         name = excluded.name,
         input = excluded.input,
         output = excluded.output,
         metadata = excluded.metadata,
         updated_at = excluded.updated_at`,
    ).run(
      trace.id,
      trace.sessionId,
      trace.workspaceRoot ?? null,
      trace.name ?? null,
      trace.timestamp,
      toJson(trace.input),
      toJson(trace.output),
      toJson(trace.metadata),
      ts,
      ts,
    );

    const insertObs = db.prepare(
      `INSERT INTO observations
         (id, trace_id, parent_observation_id, type, name, level, status_message,
          start_time, end_time, completion_start_time,
          model, model_parameters, input, output, metadata,
          usage_details, cost_details,
          input_usage, output_usage, total_usage, input_cost, output_cost, total_cost,
          tool_definitions, tool_calls, tool_call_names, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         parent_observation_id = excluded.parent_observation_id,
         name = excluded.name,
         level = excluded.level,
         status_message = excluded.status_message,
         end_time = excluded.end_time,
         completion_start_time = excluded.completion_start_time,
         model = excluded.model,
         model_parameters = excluded.model_parameters,
         input = excluded.input,
         output = excluded.output,
         metadata = excluded.metadata,
         usage_details = excluded.usage_details,
         cost_details = excluded.cost_details,
         input_usage = excluded.input_usage,
         output_usage = excluded.output_usage,
         total_usage = excluded.total_usage,
         input_cost = excluded.input_cost,
         output_cost = excluded.output_cost,
         total_cost = excluded.total_cost,
         tool_definitions = excluded.tool_definitions,
         tool_calls = excluded.tool_calls,
         tool_call_names = excluded.tool_call_names`,
    );

    for (const o of observations) {
      insertObs.run(
        o.id,
        trace.id,
        o.parentObservationId ?? null,
        o.type,
        o.name ?? null,
        o.level ?? "DEFAULT",
        o.statusMessage ?? null,
        o.startTime,
        o.endTime ?? null,
        o.completionStartTime ?? null,
        o.model ?? null,
        toJson(o.modelParameters),
        toJson(o.input),
        toJson(o.output),
        toJson(o.metadata),
        toJson(o.usageDetails),
        toJson(o.costDetails),
        o.inputUsage ?? null,
        o.outputUsage ?? null,
        o.totalUsage ?? null,
        o.inputCost ?? null,
        o.outputCost ?? null,
        o.totalCost ?? null,
        toJson(o.toolDefinitions),
        toJson(o.toolCalls),
        toJson(o.toolCallNames),
        ts,
      );
    }
  });
  tx();
}

// ============================================================
// 追踪：读取
// ============================================================

export function listTraces(
  db: LangfuseDb,
  opts: {
    sessionId?: string;
    workspaceRoot?: string;
    fromTimestamp?: number;
    toTimestamp?: number;
    limit?: number;
    offset?: number;
  } = {},
): TraceRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.sessionId) {
    where.push("session_id = ?");
    args.push(opts.sessionId);
  }
  if (opts.workspaceRoot) {
    where.push("workspace_root = ?");
    args.push(opts.workspaceRoot);
  }
  if (opts.fromTimestamp !== undefined) {
    where.push("timestamp >= ?");
    args.push(opts.fromTimestamp);
  }
  if (opts.toTimestamp !== undefined) {
    where.push("timestamp <= ?");
    args.push(opts.toTimestamp);
  }
  args.push(opts.limit ?? 200, opts.offset ?? 0);
  return db
    .prepare(
      `SELECT * FROM traces
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY timestamp DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...(args as never[])) as TraceRow[];
}

export function getTrace(db: LangfuseDb, id: string): TraceRow | null {
  return (db.prepare(`SELECT * FROM traces WHERE id = ?`).get(id) as TraceRow) ?? null;
}

export function listObservations(db: LangfuseDb, traceId: string): ObservationRow[] {
  return db
    .prepare(`SELECT * FROM observations WHERE trace_id = ? ORDER BY start_time, id`)
    .all(traceId) as ObservationRow[];
}

export function getObservation(db: LangfuseDb, id: string): ObservationRow | null {
  return (
    (db.prepare(`SELECT * FROM observations WHERE id = ?`).get(id) as ObservationRow) ?? null
  );
}

/** 会话列表：把 traces 按 session_id 聚合，供"追踪"页左栏选择会话。 */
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

export function listTraceSessions(
  db: LangfuseDb,
  opts: { limit?: number } = {},
): TraceSessionSummary[] {
  return db
    .prepare(
      `SELECT
         t.session_id,
         MAX(t.workspace_root) AS workspace_root,
         COUNT(DISTINCT t.id) AS trace_count,
         (SELECT COUNT(*) FROM observations o
            JOIN traces t2 ON t2.id = o.trace_id
           WHERE t2.session_id = t.session_id) AS observation_count,
         MIN(t.timestamp) AS first_ts,
         MAX(t.timestamp) AS last_ts,
         (SELECT SUM(o.total_cost) FROM observations o
            JOIN traces t2 ON t2.id = o.trace_id
           WHERE t2.session_id = t.session_id) AS total_cost,
         (SELECT SUM(o.total_usage) FROM observations o
            JOIN traces t2 ON t2.id = o.trace_id
           WHERE t2.session_id = t.session_id) AS total_usage
       FROM traces t
       GROUP BY t.session_id
       ORDER BY last_ts DESC
       LIMIT ?`,
    )
    .all(opts.limit ?? 200) as TraceSessionSummary[];
}

export function deleteTracesBySession(db: LangfuseDb, sessionId: string): number {
  return db.prepare(`DELETE FROM traces WHERE session_id = ?`).run(sessionId).changes;
}

// ============================================================
// 追踪采集开关
// ============================================================

/** 没有记录时视为启用 —— 默认全采，用户显式关掉才不采。 */
export function isTraceEnabled(db: LangfuseDb, workspaceRoot: string | null | undefined): boolean {
  if (!workspaceRoot) return true;
  const row = db
    .prepare(`SELECT enabled FROM trace_settings WHERE workspace_root = ?`)
    .get(workspaceRoot) as { enabled: number } | undefined;
  if (!row) return true;
  return row.enabled !== 0;
}

export function setTraceEnabled(
  db: LangfuseDb,
  workspaceRoot: string,
  enabled: boolean,
): TraceSettingRow {
  db.prepare(
    `INSERT INTO trace_settings (workspace_root, enabled, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(workspace_root) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(workspaceRoot, enabled ? 1 : 0, nowMs());
  return db
    .prepare(`SELECT * FROM trace_settings WHERE workspace_root = ?`)
    .get(workspaceRoot) as TraceSettingRow;
}

export function listTraceSettings(db: LangfuseDb): TraceSettingRow[] {
  return db
    .prepare(`SELECT * FROM trace_settings ORDER BY workspace_root`)
    .all() as TraceSettingRow[];
}

// ============================================================
// 评测模型配置
// ============================================================

/** 单例配置：只保留一行，读到空则返回 null（调用方回退到 UDASH 的主模型配置）。 */
export function getEvalModelConfig(db: LangfuseDb): EvalModelConfigRow | null {
  return (
    (db.prepare(`SELECT * FROM eval_model_config ORDER BY updated_at DESC LIMIT 1`).get() as
      | EvalModelConfigRow
      | undefined) ?? null
  );
}

export function setEvalModelConfig(
  db: LangfuseDb,
  input: {
    mode?: string;
    provider?: string | null;
    baseUrl?: string | null;
    apiKey?: string | null;
    model?: string | null;
    modelParams?: unknown;
  },
): EvalModelConfigRow {
  const ts = nowMs();
  const existing = getEvalModelConfig(db);
  if (existing) {
    db.prepare(
      `UPDATE eval_model_config
       SET mode = ?, provider = ?, base_url = ?, api_key = ?, model = ?, model_params = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.mode ?? existing.mode ?? "inherit",
      input.provider ?? null,
      input.baseUrl ?? null,
      input.apiKey ?? null,
      input.model ?? null,
      toJson(input.modelParams),
      ts,
      existing.id,
    );
    return db
      .prepare(`SELECT * FROM eval_model_config WHERE id = ?`)
      .get(existing.id) as EvalModelConfigRow;
  }
  const id = genId();
  db.prepare(
    `INSERT INTO eval_model_config (id, mode, provider, base_url, api_key, model, model_params, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.mode ?? "inherit",
    input.provider ?? null,
    input.baseUrl ?? null,
    input.apiKey ?? null,
    input.model ?? null,
    toJson(input.modelParams),
    ts,
  );
  return db.prepare(`SELECT * FROM eval_model_config WHERE id = ?`).get(id) as EvalModelConfigRow;
}

// ============================================================
// JSON 反序列化辅助（供上层直接把行转成领域对象）
// ============================================================

export const json = {
  parse: fromJson,
  stringify: toJson,
};
