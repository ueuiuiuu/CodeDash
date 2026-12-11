/**
 * 一次评测记录的结论视图
 *
 * 呈现上刻意分两层，因为这两层回答的是不同的问题：
 *   1. **整体结论**（按分数名聚合）：这次评测整体怎么样、有没有系统性短板；
 *   2. **每个会话一行**（分数名做列）：哪一次对话拖低了整体 —— 均值会把这东西藏起来。
 *
 * 所有聚合都带 `runId` 条件（在 `langfuse:evaluations:get` 里做的），所以这里显示的
 * **只是这一次评测**的结果，不会混进同一个会话集的其它评测 —— 这正是"每次评测留痕"的用法。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { EvaluationDetail, ScoreAggregateRow } from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  Badge,
  Button,
  ErrorNote,
  Spinner,
  Table,
  Td,
  Th,
  Tr,
  cn,
  formatDuration,
  formatTime,
} from "../ui-kit";

/** 把一个分数名在某个会话上的聚合压成单元格文本 */
function cellText(row: ScoreAggregateRow | undefined): string {
  if (!row || row.count === 0) return "—";
  if (row.data_type === "NUMERIC" && row.avg_value !== null) {
    return `${row.avg_value.toFixed(2)}${row.count > 1 ? ` (${row.count})` : ""}`;
  }
  if (row.data_type === "BOOLEAN" && row.avg_value !== null) {
    return `${(row.avg_value * 100).toFixed(0)}%${row.count > 1 ? ` (${row.count})` : ""}`;
  }
  return `${row.count} 条`;
}

/** 整体结论里每个分数名一行，数值分带一个条形 */
function OverallRow({ row }: { row: ScoreAggregateRow }) {
  const ratio =
    row.data_type === "NUMERIC" && row.avg_value !== null
      ? Math.max(
          0,
          Math.min(1, row.max_value && row.max_value > 0 ? row.avg_value / row.max_value : row.avg_value),
        )
      : row.data_type === "BOOLEAN" && row.avg_value !== null
        ? Math.max(0, Math.min(1, row.avg_value))
        : null;

  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-card/60 px-3 py-2">
      <div className="flex items-baseline gap-2">
        <span className="truncate text-xs font-medium text-foreground">{row.name}</span>
        <Badge tone="neutral">{row.count} 条</Badge>
        <span className="ml-auto text-xs text-foreground-secondary">
          {row.data_type === "NUMERIC" && row.avg_value !== null
            ? `均值 ${row.avg_value.toFixed(3)}（${row.min_value ?? "—"} ~ ${row.max_value ?? "—"}）`
            : row.data_type === "BOOLEAN" && row.avg_value !== null
              ? `命中率 ${(row.avg_value * 100).toFixed(1)}%`
              : "见下方按会话明细"}
        </span>
      </div>
      {ratio !== null ? (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full",
              ratio >= 0.8 ? "bg-light-green" : ratio >= 0.5 ? "bg-light-yellow" : "bg-light-red",
            )}
            style={{ width: `${Math.max(2, ratio * 100)}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export default function EvaluationResults({
  evaluationId,
  onNavigateToTraces,
  onDelete,
  refreshKey,
}: {
  evaluationId: string;
  onNavigateToTraces?: (sessionId: string) => void;
  onDelete?: (evaluationId: string) => void;
  /** 外部要求刷新（比如刚跑完一次评测） */
  refreshKey?: number;
}) {
  const [data, setData] = useState<EvaluationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setLoading(true);
      try {
        setData(await lfApi.evaluations.get({ evaluationId }));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [evaluationId],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // 评测是逐个会话落分的，跑的时候会持续推送状态；防抖后刷新，避免边跑边刷屏
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const dispose = lfApi.runs.onChanged(() => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load({ silent: true }), 600);
    });
    return () => {
      dispose?.();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  const scoreNames = useMemo(() => (data?.overall ?? []).map((r) => r.name), [data]);

  if (loading) return <Spinner label="读取评测结论…" />;
  if (error) return <ErrorNote message={error} />;
  if (!data) return null;

  const { evaluation } = data;
  const unscored = data.memberCount - data.scoredMembers;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
        <span className="font-medium text-foreground">{evaluation.name}</span>
        <Badge
          tone={
            evaluation.status === "COMPLETED"
              ? "success"
              : evaluation.status === "FAILED"
                ? "danger"
                : "info"
          }
        >
          {evaluation.status === "COMPLETED"
            ? "已完成"
            : evaluation.status === "FAILED"
              ? "失败"
              : "进行中"}
        </Badge>
        <span className="text-muted-foreground">
          会话集：{evaluation.sessionSetName ?? "（独立评测，不属于任何会话集）"}
        </span>
        <span className="text-muted-foreground">{formatTime(evaluation.createdAt)}</span>
        {evaluation.endedAt && evaluation.startedAt ? (
          <span className="text-muted-foreground">
            耗时 {formatDuration(evaluation.endedAt - evaluation.startedAt)}
          </span>
        ) : null}
        <span className="text-muted-foreground">
          {evaluation.scoreCount} 条分数 · {evaluation.evaluatorIds.length} 个评测器
          {evaluation.scope ? ` · ${evaluation.scope}` : ""}
        </span>
        {onDelete ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => onDelete(evaluation.id)}
          >
            删除这条评测
          </Button>
        ) : null}
      </div>

      {evaluation.error ? <ErrorNote message={evaluation.error} /> : null}

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          共 {data.memberCount} 个会话，其中{" "}
          <strong className="text-foreground">{data.scoredMembers}</strong> 个在这次评测里产出了分
        </span>
        {unscored > 0 ? <Badge tone="warning">{unscored} 个没有分</Badge> : null}
      </div>

      {data.overall.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
          这次评测没有产出任何分数。点上面列表里的其它评测，或重新建一次评测。
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-bold text-foreground-secondary">整体结论</h3>
            {data.overall.map((row) => (
              <OverallRow key={`${row.name}-${row.data_type}`} row={row} />
            ))}
            {data.categories.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-md border border-border bg-card/60 px-3 py-2">
                <span className="text-xs font-medium text-foreground">分类分布</span>
                {Object.entries(
                  data.categories.reduce<Record<string, string[]>>((acc, c) => {
                    (acc[c.name] ??= []).push(`${c.string_value ?? "(空)"}×${c.count}`);
                    return acc;
                  }, {}),
                ).map(([name, list]) => (
                  <span key={name} className="text-[11px] text-muted-foreground">
                    {name}：{list.join("，")}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-bold text-foreground-secondary">
              每个会话的结果（列是分数名；括号里是该会话上这个分数的条数）
            </h3>
            <Table>
              <thead>
                <tr>
                  <Th>会话</Th>
                  <Th className="w-20">来源</Th>
                  <Th className="w-16" align="right">
                    轮次
                  </Th>
                  {scoreNames.map((n) => (
                    <Th key={n} className="w-28" align="right">
                      {n}
                    </Th>
                  ))}
                  <Th className="w-24">备注</Th>
                </tr>
              </thead>
              <tbody>
                {data.members.map((m) => {
                  const byName = new Map(m.scores.map((s) => [s.name, s]));
                  return (
                    <Tr key={m.runId}>
                      <Td className="max-w-[260px]">
                        <div className="truncate" title={m.label}>
                          {m.label}
                        </div>
                        {m.sessionId ? (
                          <button
                            type="button"
                            className="text-[10px] text-link hover:underline"
                            onClick={() => onNavigateToTraces?.(m.sessionId as string)}
                          >
                            {m.sessionId.slice(0, 12)} · 看追踪
                          </button>
                        ) : null}
                      </Td>
                      <Td>
                        <Badge tone={m.source === "IMPORTED" ? "info" : "neutral"}>
                          {m.source === "IMPORTED" ? "导入" : "执行"}
                        </Badge>
                      </Td>
                      <Td align="right" className="tabular-nums">
                        {m.turns || "—"}
                      </Td>
                      {scoreNames.map((n) => (
                        <Td key={n} align="right" className="tabular-nums">
                          {cellText(byName.get(n))}
                        </Td>
                      ))}
                      <Td className="text-[11px] text-muted-foreground">
                        {m.scoredCount === 0
                          ? "没有分"
                          : m.status === "FAILED"
                            ? (m.error ?? "执行失败").slice(0, 40)
                            : ""}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            {data.members.length === 0 ? (
              <p className="text-xs text-muted-foreground">这个会话集里没有会话了。</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
