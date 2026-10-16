/**
 * SQLite 行 → Langfuse 前端领域类型的映射
 *
 * 这是"我们的库"与"移植过来的 Langfuse 组件"之间的唯一接缝。移植过来的树、时间轴、
 * IO 查看器消费的是 Langfuse 自己的领域类型（TraceDomain / Observation 的子集），
 * 而我们的库里存的是形状相近但命名不同的行（蛇形列、时间戳是毫秒整数、JSON 列是文本）。
 * 把转换集中在这一个文件里，好处是：以后库表加列只改这里，组件完全不用动。
 *
 * 这里刻意**不**复刻 Langfuse 的服务端转换函数（traces_converters.ts 那一套）：
 * 那是从 ClickHouse 行转的，带一堆 is_deleted / event_ts / provided_* 的折叠逻辑，
 * 我们没有那些语义。只对齐前端真正读取的字段。
 */

import type { ScoreDomain, TraceDomain } from "@langfuse/shared";
import type { WithStringifiedMetadata } from "@/src/utils/clientSideDomainTypes";
import type { ObservationReturnTypeWithMetadata } from "@/src/server/api/routers/traces";

import type { Observation, Trace } from "../../store/langfuse-types";

/** TraceDataProvider 期望的形状（见上游 TraceDataContext.tsx 的 TraceType） */
export type LangfuseTraceLike = Omit<
  WithStringifiedMetadata<TraceDomain>,
  "input" | "output"
> & {
  input: string | null;
  output: string | null;
  latency?: number;
};

/**
 * 把一批 observation 的耗时算进它们的父节点，得到 trace 级的总延迟。
 * Langfuse 的服务端是直接用 trace 的 timestamp..maxEndTime 算的，这里保持同样口径：
 * trace 自身没有 end_time 列，所以取所有顶层观测的最晚结束时间。
 */
function computeTraceLatency(rows: Observation[]): number | undefined {
  let maxEnd = 0;
  for (const r of rows) {
    if (r.end_time && r.end_time > maxEnd) maxEnd = r.end_time;
  }
  if (!maxEnd) return undefined;
  const minStart = rows.reduce(
    (min, r) => (r.start_time && r.start_time < min ? r.start_time : min),
    Number.MAX_SAFE_INTEGER,
  );
  if (!Number.isFinite(minStart) || maxEnd <= minStart) return undefined;
  return (maxEnd - minStart) / 1000;
}

/**
 * 行 → TraceDataProvider 需要的 trace 对象。
 *
 * projectId 在 UDASH 里没有对应概念（Langfuse 用它做多租户隔离），这里填 workspaceRoot，
 * 让组件内部任何按 projectId 做的比较/展示都有一个稳定且可读的值，
 * 而不是填一个看起来像真 ID 的假常量。
 */
export function toLangfuseTrace(
  row: Trace,
  observations: Observation[],
): LangfuseTraceLike {
  return {
    id: row.id,
    name: row.name,
    timestamp: new Date(row.timestamp),
    environment: "default",
    tags: [],
    bookmarked: false,
    public: false,
    release: null,
    version: null,
    input: row.input,
    output: row.output,
    metadata: row.metadata,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    sessionId: row.session_id,
    userId: null,
    projectId: row.workspace_root ?? "udash",
    latency: computeTraceLatency(observations),
  };
}

/** usage_details / cost_details 是 JSON 文本，转成 Langfuse 期望的数字记录 */
function numericRecord(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const n = typeof v === "number" ? v : Number(v);
      if (Number.isFinite(n)) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function parseJsonOrNull(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // 坏 JSON 原样返回字符串，比丢掉内容更有助于排查
    return raw;
  }
}

function parseStringRecord(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      out[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * 行 → 树/时间轴消费的 observation。
 *
 * 注意 `ObservationReturnTypeWithMetadata` 把 input / output 剔掉了 —— 这是上游的
 * 刻意设计：观测列表只带指标，输入输出按需单独拉（可能非常大）。
 * 所以这里不填 input/output，IO 由面板在选中节点时按 id 另外查。
 */
export function toLangfuseObservation(
  row: Observation,
  trace: Pick<Trace, "session_id" | "workspace_root" | "name">,
): ObservationReturnTypeWithMetadata {
  const start = row.start_time;
  const end = row.end_time;
  const firstToken = row.completion_start_time;

  return {
    id: row.id,
    traceId: row.trace_id,
    traceName: trace.name,
    traceTags: [],
    projectId: trace.workspace_root ?? "udash",
    environment: "default",
    type: row.type,
    startTime: new Date(start),
    endTime: end ? new Date(end) : null,
    name: row.name,
    // ObservationReturnTypeWithMetadata 把 metadata 从 Observation 里 omit 掉后又
    // 以 `string | null` 重新加回（因为它是序列化过再传给前端的），所以这里必须给。
    metadata: row.metadata,
    parentObservationId: row.parent_observation_id,
    level: row.level,
    statusMessage: row.status_message,
    version: null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.created_at),
    model: row.model,
    internalModelId: null,
    // jsonSchema 是 zod 的宽松 JSON 类型，这里已解析成 unknown，需显式转换
    modelParameters: parseJsonOrNull(row.model_parameters) as never,
    completionStartTime: firstToken ? new Date(firstToken) : null,
    promptId: null,
    promptName: null,
    promptVersion: null,
    // 上游的 latency / timeToFirstToken 单位是秒
    latency: end ? (end - start) / 1000 : null,
    timeToFirstToken: firstToken ? (firstToken - start) / 1000 : null,
    providedUsageDetails: numericRecord(row.usage_details),
    usageDetails: numericRecord(row.usage_details),
    costDetails: numericRecord(row.cost_details),
    providedCostDetails: numericRecord(row.cost_details),
    inputCost: row.input_cost,
    outputCost: row.output_cost,
    totalCost: row.total_cost,
    inputUsage: row.input_usage ?? 0,
    outputUsage: row.output_usage ?? 0,
    totalUsage: row.total_usage ?? 0,
    usagePricingTierId: null,
    usagePricingTierName: null,
    toolDefinitions: parseStringRecord(row.tool_definitions),
    toolCalls: row.tool_calls ? (parseJsonOrNull(row.tool_calls) as string[] | null) : null,
    toolCallNames: row.tool_call_names
      ? (parseJsonOrNull(row.tool_call_names) as string[] | null)
      : null,
    // 会话信息挂在 observation 上，供会话视图使用
    sessionId: trace.session_id,
    userId: null,
    release: null,
  };
}

/**
 * UDASH 评分行 → Langfuse 的 ScoreDomain。
 *
 * ScoreDomain 是一个判别联合（NUMERIC / BOOLEAN / CATEGORICAL / TEXT 各有自己的
 * 值字段），这里按 data_type 分别构造，避免用一个宽松对象糊过去 —— 组件里有对
 * dataType 的分支渲染，类型对了分支才不会走空。
 */
export function toLangfuseScore(
  row: {
    id: string;
    name: string;
    value: number | null;
    string_value: string | null;
    data_type: string;
    source: string;
    comment: string | null;
    metadata: string | null;
    trace_id: string | null;
    session_id: string | null;
    observation_id: string | null;
    timestamp: number;
  },
  projectId: string,
): WithStringifiedMetadata<ScoreDomain> | null {
  const base = {
    id: row.id,
    projectId,
    environment: "default",
    name: row.name,
    source: row.source === "API" ? "API" : row.source === "ANNOTATION" ? "ANNOTATION" : "EVAL",
    authorUserId: null,
    comment: row.comment,
    metadata: row.metadata,
    configId: null,
    queueId: null,
    executionTraceId: null,
    createdAt: new Date(row.timestamp),
    updatedAt: new Date(row.timestamp),
    timestamp: new Date(row.timestamp),
    traceId: row.trace_id,
    sessionId: row.session_id,
    datasetRunId: null,
    observationId: row.observation_id,
    longStringValue: "",
    // 判别联合里每个分支都要求有 stringValue（非分类分时为 null），
    // 放在 base 上可以一次满足所有分支，避免逐个分支补写。
    stringValue: null as string | null,
  } as const;

  if (row.data_type === "NUMERIC" && row.value !== null) {
    return { ...base, dataType: "NUMERIC", value: row.value };
  }
  if (row.data_type === "BOOLEAN" && row.value !== null) {
    return { ...base, dataType: "BOOLEAN", value: row.value };
  }
  if (row.data_type === "CATEGORICAL" && row.string_value !== null) {
    return { ...base, dataType: "CATEGORICAL", value: row.value ?? 0, stringValue: row.string_value };
  }
  if (row.data_type === "TEXT") {
    return { ...base, dataType: "TEXT", value: row.value ?? 0, stringValue: row.string_value ?? "" };
  }
  // CORRECTION 与其它未知类型不参与树的分数徽章展示
  return null;
}

// ============================================================
// 数据集条目：输入 ⇄ 文本
// ============================================================

/**
 * 把条目的 `input` 解析成"按轮次的输入列表"。
 *
 * 与主进程 `langfuse-db.ts` 的 `itemInputTurns` 是同一套规则（两边各一份，
 * 因为渲染层不能 import 主进程代码）。三种历史形态都要能读：
 *   1. `{"turns": ["第一轮", "第二轮"]}` —— 编辑器现在的写法
 *   2. `"一句话"`                        —— 早期把整段输入当字符串存
 *   3. 其它任意 JSON                     —— 当结构化参数用，序列化成一整轮
 */
export function itemInputTurns(rawInput: string | null | undefined): string[] {
  const text = String(rawInput ?? "").trim();
  if (!text) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // 不是 JSON 就当作一整轮纯文本（直接粘一段话进来是最常见的用法）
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

/** 条目 `input` 的规范写法：多轮文本统一成 `{"turns": [...]}` */
export function buildItemInput(turns: string[]): { turns: string[] } {
  return { turns: turns.map((t) => t ?? "").filter((t) => t.trim()) };
}
