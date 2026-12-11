/**
 * 追踪数据的聚合层：把 observations 转成 Langfuse 图表能吃的 `DataPoint[]`
 *
 * 为什么单独成文件、且全是纯函数：
 *   图表画得对不对，取决于"分桶/求和/分组"这些算术对不对，而这块逻辑跟 React
 *   和绘图无关。抽出来之后可以直接用测试覆盖（见 test/langfuse-eval.test.cjs），
 *   不必靠肉眼看图去判断"这个数是不是错了"。
 *
 * 数据契约（来自 Langfuse 的 chart-library/chart-props.ts）：
 *   DataPoint = { time_dimension, dimension, metric }
 *   - time_dimension：时间序列图的 X 轴（ISO 字符串）；分类图不用
 *   - dimension：多序列图的分组（例如按 observation.type 分线）
 *   - metric：数值；null 表示"这个桶确实没有值"，图会画成断点而不是 0
 */

import type { Observation, ObservationType } from "../../store/langfuse-types";

/** 与 chart-library 的 DataPoint 对齐 */
export type DataPoint = {
  time_dimension: string | undefined;
  dimension: string | undefined;
  metric: number | null;
};

export type SeriesMetric = "latency" | "tokens" | "cost" | "count";

/**
 * 时间粒度选项。
 * 粒度选得比数据跨度还细会得到一堆空桶；选得太粗则看不到节奏 ——
 * 所以默认让调用方挑，界面上给几个常见档位。
 */
export const TIME_GRAINS: Array<{ label: string; ms: number }> = [
  { label: "10 秒", ms: 10_000 },
  { label: "1 分钟", ms: 60_000 },
  { label: "5 分钟", ms: 5 * 60_000 },
  { label: "1 小时", ms: 60 * 60_000 },
  { label: "1 天", ms: 24 * 60 * 60_000 },
];

/** 一个观测的指标取值。缺值返回 null，由调用方决定"跳过"还是"记 0" */
export function metricOf(obs: Observation, metric: SeriesMetric): number | null {
  switch (metric) {
    case "count":
      return 1;
    case "tokens":
      return obs.total_usage ?? null;
    case "cost":
      return obs.total_cost ?? null;
    case "latency":
      // 单位换算成秒：毫秒数直接画在图上，Y 轴会是 12345 这种不好读的数
      return obs.end_time ? (obs.end_time - obs.start_time) / 1000 : null;
    default:
      return null;
  }
}

export const METRIC_LABEL: Record<SeriesMetric, string> = {
  latency: "耗时（秒）",
  tokens: "Token 数",
  cost: "成本（美元）",
  count: "调用次数",
};

/** 多序列时用的分组字段 */
export type SeriesGroup = "type" | "model" | "none";

function groupValue(obs: Observation, group: SeriesGroup): string {
  if (group === "type") return obs.type;
  if (group === "model") return obs.model ?? "（未知模型）";
  return "全部";
}

/**
 * 按时间分桶的序列。
 *
 * 聚合方式随指标而定，这不是可以统一处理的细节：
 *   - latency 是"每次调用的耗时"，一个桶里有多次调用就该看**平均**（看总和没有意义）
 *   - tokens / cost 是"消耗量"，一个桶里应当**求和**
 *   - count 自然是**计数**
 * 用平均值去汇总 token 会得到"平均每次调用用了多少 token"，
 * 与"这段时间一共用了多少"完全是两回事，容易被误读。
 */
export function timeSeries(
  observations: Observation[],
  opts: { metric: SeriesMetric; grainMs: number; group?: SeriesGroup },
): DataPoint[] {
  const { metric, grainMs, group = "type" } = opts;
  const useAverage = metric === "latency";

  /** key = 桶起点(ms) | group */
  const buckets = new Map<string, { bucketStart: number; dimension: string; values: number[] }>();

  for (const obs of observations) {
    const value = metricOf(obs, metric);
    if (value === null) continue;
    const bucketStart = Math.floor(obs.start_time / grainMs) * grainMs;
    const dimension = groupValue(obs, group);
    const key = `${bucketStart}|${dimension}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { bucketStart, dimension, values: [] };
      buckets.set(key, bucket);
    }
    bucket.values.push(value);
  }

  const points: DataPoint[] = [];
  for (const bucket of buckets.values()) {
    const sum = bucket.values.reduce((a, b) => a + b, 0);
    points.push({
      time_dimension: new Date(bucket.bucketStart).toISOString(),
      dimension: group === "none" ? undefined : bucket.dimension,
      metric: useAverage ? sum / bucket.values.length : sum,
    });
  }

  // 图表库按 time_dimension 排序更稳（不同来源的 Map 迭代顺序不保证）
  points.sort((a, b) => String(a.time_dimension).localeCompare(String(b.time_dimension)));
  return points;
}

/**
 * 按某个字段计数的分类分布。
 * metric 用 null 之外的 0 表示"该类别有 0 个"是不对的，所以这里只输出实际存在的类别。
 */
export function categorical(
  observations: Observation[],
  field: "type" | "level" | "model" | "tool",
): DataPoint[] {
  const counts = new Map<string, number>();

  for (const obs of observations) {
    const values: string[] = (() => {
      switch (field) {
        case "type":
          return [obs.type];
        case "level":
          return [obs.level];
        case "model":
          return obs.model ? [obs.model] : [];
        case "tool": {
          // 一次工具调用可能挂多个名字，逐个计数（更能反映"哪个工具最常用"）
          if (obs.tool_call_names) {
            try {
              const parsed: unknown = JSON.parse(obs.tool_call_names);
              if (Array.isArray(parsed)) return parsed.map(String);
            } catch {
              /* 坏 JSON 忽略 */
            }
          }
          return obs.name && obs.type === "TOOL" ? [obs.name] : [];
        }
        default:
          return [];
      }
    })();

    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([dimension, count]) => ({
      time_dimension: undefined,
      dimension,
      metric: count,
    }))
    .sort((a, b) => (b.metric ?? 0) - (a.metric ?? 0));
}

/** 顶部概览用的汇总数字（不是图表，是几个大数） */
export type TraceOverview = {
  traceCount: number;
  observationCount: number;
  generationCount: number;
  toolCount: number;
  errorCount: number;
  totalTokens: number;
  totalCost: number;
  /** 所有观测的墙钟跨度（秒） */
  wallClockSeconds: number | null;
};

export function overviewOf(observations: Observation[], traceCount: number): TraceOverview {
  let minStart = Number.MAX_SAFE_INTEGER;
  let maxEnd = 0;
  let totalTokens = 0;
  let totalCost = 0;
  let generationCount = 0;
  let toolCount = 0;
  let errorCount = 0;

  for (const obs of observations) {
    if (obs.start_time && obs.start_time < minStart) minStart = obs.start_time;
    if (obs.end_time && obs.end_time > maxEnd) maxEnd = obs.end_time;
    totalTokens += obs.total_usage ?? 0;
    totalCost += obs.total_cost ?? 0;
    if (obs.type === "GENERATION") generationCount++;
    if (obs.type === "TOOL") toolCount++;
    if (obs.level === "ERROR") errorCount++;
  }

  return {
    traceCount,
    observationCount: observations.length,
    generationCount,
    toolCount,
    errorCount,
    totalTokens,
    totalCost,
    wallClockSeconds:
      maxEnd > 0 && minStart < Number.MAX_SAFE_INTEGER ? (maxEnd - minStart) / 1000 : null,
  };
}

/** 观测类型的中文名（图表轴的标签） */
export const OBSERVATION_TYPE_LABEL: Record<ObservationType, string> = {
  SPAN: "步骤",
  EVENT: "事件",
  GENERATION: "模型调用",
  TOOL: "工具",
  AGENT: "Agent",
  CHAIN: "链",
  RETRIEVER: "检索",
  EVALUATOR: "评测器",
  EMBEDDING: "嵌入",
  GUARDRAIL: "护栏",
};
