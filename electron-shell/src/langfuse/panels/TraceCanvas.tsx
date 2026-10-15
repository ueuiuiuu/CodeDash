/**
 * 追踪分析画布
 *
 * 把追踪数据聚合成图表 —— 这是"看清整体"的视图，与树视图（看清单个 turn 的细节）
 * 互补。图表本身用的是**移植过来的 Langfuse chart-library**（`Chart` 组件），
 * 它是一套自研 SVG 图表（d3-scale/shape），不依赖 recharts 之类第三方库。
 *
 * 数据流的边界很清楚：
 *   SQLite 行 → data/aggregate.ts 的纯函数 → DataPoint[] → Langfuse 的 Chart
 * 中间那层是纯函数，所以"分桶算错了"这类问题可以用测试发现，不必靠看图猜。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { Chart } from "@/src/features/widgets/chart-library/Chart";
import type { DataPoint } from "@/src/features/widgets/chart-library/chart-props";

import type { Observation } from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  METRIC_LABEL,
  TIME_GRAINS,
  categorical,
  overviewOf,
  timeSeries,
  type SeriesGroup,
  type SeriesMetric,
  type TraceOverview,
} from "../data/aggregate";
import { Badge, Button, Card, EmptyState, ErrorNote, Field, Select, Spinner } from "../ui-kit";

/** 一次最多聚合多少条 trace 的观测，避免会话很长时把界面拖住 */
const MAX_TRACES = 60;

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="flex flex-col gap-1 p-3">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="text-lg font-bold tabular-nums text-foreground">{value}</span>
      {hint ? <span className="text-[10px] text-foreground-tertiary">{hint}</span> : null}
    </Card>
  );
}

export default function TraceCanvas({
  sessionId,
  sessionLabel,
}: {
  /** 选中的会话；为空时聚合最近的 trace */
  sessionId: string | null;
  sessionLabel?: string;
}) {
  const [observations, setObservations] = useState<Observation[]>([]);
  const [traceCount, setTraceCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [metric, setMetric] = useState<SeriesMetric>("latency");
  const [grainMs, setGrainMs] = useState(60_000);
  const [group, setGroup] = useState<SeriesGroup>("type");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const traces = await lfApi.traces.list(
        sessionId ? { sessionId, limit: MAX_TRACES } : { limit: MAX_TRACES },
      );
      setTraceCount(traces.length);
      if (traces.length === 0) {
        setObservations([]);
        return;
      }
      // 并行取每个 trace 的观测。trace 数量已限流到 MAX_TRACES，
      // 且这是本地 SQLite 查询（毫秒级），不需要额外的并发控制。
      const all = await Promise.all(
        traces.map((tr) => lfApi.traces.observations(tr.id).catch(() => [] as Observation[])),
      );
      setObservations(all.flat());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const overview: TraceOverview = useMemo(
    () => overviewOf(observations, traceCount),
    [observations, traceCount],
  );

  const latencySeries = useMemo(
    () => timeSeries(observations, { metric, grainMs, group }),
    [observations, metric, grainMs, group],
  );
  const tokenSeries = useMemo(
    () => timeSeries(observations, { metric: "tokens", grainMs, group: "model" }),
    [observations, grainMs],
  );
  const typeBars = useMemo(() => categorical(observations, "type"), [observations]);
  const modelBars = useMemo(() => categorical(observations, "model"), [observations]);
  const toolBars = useMemo(() => categorical(observations, "tool"), [observations]);
  const levelBars = useMemo(() => categorical(observations, "level"), [observations]);

  if (loading) return <Spinner label="聚合追踪数据…" />;

  if (observations.length === 0) {
    return (
      <EmptyState
        title="没有可聚合的追踪数据"
        description={
          sessionId
            ? "这个会话还没有观测记录。任务执行完成一轮后就会有数据。"
            : "还没有任何追踪数据。先在 UDASH 里跑一轮对话，或到「任务」页跑一个任务。"
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote message={error} /> : null}

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{sessionLabel ? `聚合范围：${sessionLabel}` : "聚合范围：最近的全部 trace"}</span>
        <span>·</span>
        <span>{overview.traceCount} 个 turn</span>
        <span>·</span>
        <span>{overview.observationCount} 个观测</span>
        {overview.errorCount > 0 ? (
          <>
            <span>·</span>
            <Badge tone="danger">{overview.errorCount} 个错误</Badge>
          </>
        ) : null}
        <div className="ml-auto">
          <Button size="sm" onClick={() => void load()}>
            重新聚合
          </Button>
        </div>
      </div>

      {/* 概览数字 */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard
          label="模型调用"
          value={String(overview.generationCount)}
          hint={`工具调用 ${overview.toolCount} 次`}
        />
        <StatCard label="Token 总量" value={overview.totalTokens.toLocaleString()} />
        <StatCard
          label="成本"
          value={overview.totalCost > 0 ? `$${overview.totalCost.toFixed(4)}` : "—"}
        />
        <StatCard
          label="墙钟跨度"
          value={overview.wallClockSeconds === null ? "—" : `${overview.wallClockSeconds.toFixed(1)} 秒`}
          hint="所有观测的最早开始到最晚结束"
        />
      </div>

      {/* 时间序列 */}
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <span className="text-xs font-bold text-foreground-secondary">时间序列</span>
          <Field label="指标">
            <Select value={metric} onChange={(e) => setMetric(e.target.value as SeriesMetric)}>
              <option value="latency">耗时（取平均）</option>
              <option value="tokens">Token 数（求和）</option>
              <option value="cost">成本（求和）</option>
              <option value="count">调用次数</option>
            </Select>
          </Field>
          <Field label="时间粒度">
            <Select value={String(grainMs)} onChange={(e) => setGrainMs(Number(e.target.value))}>
              {TIME_GRAINS.map((g) => (
                <option key={g.ms} value={g.ms}>
                  {g.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="分线依据">
            <Select value={group} onChange={(e) => setGroup(e.target.value as SeriesGroup)}>
              <option value="type">观测类型</option>
              <option value="model">模型</option>
              <option value="none">不分线</option>
            </Select>
          </Field>
        </div>
        <div className="h-80">
          <Chart
            chartType={"LINE_TIME_SERIES" as never}
            data={latencySeries as DataPoint[]}
            rowLimit={2000}
            chartConfig={{
              type: "LINE_TIME_SERIES" as never,
              unit: METRIC_LABEL[metric],
              show_data_point_dots: latencySeries.length < 80,
            }}
            isLoading={false}
          />
        </div>
        <p className="text-[11px] text-muted-foreground">
          耗时按**平均**取值（一个桶里有多次调用时看总和没有意义），Token 与成本按**求和**。
        </p>
      </Card>

      {/* Token 趋势 */}
      <Card className="flex flex-col gap-3 p-4">
        <span className="text-xs font-bold text-foreground-secondary">Token 用量趋势（按模型分线）</span>
        <div className="h-72">
          <Chart
            chartType={"AREA_TIME_SERIES" as never}
            data={tokenSeries as DataPoint[]}
            rowLimit={2000}
            chartConfig={{
              type: "AREA_TIME_SERIES" as never,
              unit: "token",
            }}
            isLoading={false}
          />
        </div>
      </Card>

      {/* 分类分布 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className="flex flex-col gap-3 p-4">
          <span className="text-xs font-bold text-foreground-secondary">观测类型分布</span>
          <div className="h-64">
            <Chart
              chartType={"HORIZONTAL_BAR" as never}
              data={typeBars as DataPoint[]}
              rowLimit={20}
              chartConfig={{ type: "HORIZONTAL_BAR" as never, unit: "个" }}
              isLoading={false}
            />
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <span className="text-xs font-bold text-foreground-secondary">日志级别分布</span>
          <div className="h-64">
            <Chart
              chartType={"HORIZONTAL_BAR" as never}
              data={levelBars as DataPoint[]}
              rowLimit={10}
              chartConfig={{ type: "HORIZONTAL_BAR" as never, unit: "个" }}
              isLoading={false}
            />
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <span className="text-xs font-bold text-foreground-secondary">模型使用分布</span>
          <div className="h-64">
            <Chart
              chartType={"HORIZONTAL_BAR" as never}
              data={modelBars as DataPoint[]}
              rowLimit={20}
              chartConfig={{ type: "HORIZONTAL_BAR" as never, unit: "个" }}
              isLoading={false}
            />
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <span className="text-xs font-bold text-foreground-secondary">工具调用次数排行</span>
          <div className="h-64">
            <Chart
              chartType={"HORIZONTAL_BAR" as never}
              data={toolBars as DataPoint[]}
              rowLimit={20}
              chartConfig={{ type: "HORIZONTAL_BAR" as never, unit: "次" }}
              isLoading={false}
            />
          </div>
        </Card>
      </div>
    </div>
  );
}
