/**
 * 评测结果面板
 *
 * 展示维度按分数类型分开，因为它们的"有意义的聚合方式"本来就不同：
 *   - NUMERIC      计数 / 均值 / 最小 / 最大
 *   - BOOLEAN      命中率（均值即命中率，布尔分落库时归一成了 1/0）
 *   - CATEGORICAL  各类别的占比
 *   - TEXT         只列最近若干条，不做聚合
 *
 * 筛选按「评测器」而不是按「分数名」：用户心里想的通常是"我那个有用性评测器最近表现如何"，
 * 而分数名是评测器内部的一层细节。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  type EvaluatorWithLatest,
  type Score,
  type ScoreAggregateRow,
  type ScoreCategoryCount,
  type TraceSessionSummary,
} from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
  Tr,
  formatTime,
} from "../ui-kit";

/** 一个横向条形，用宽度表达占比。不引图表库，这种程度的可视化用 div 更轻。 */
function Bar({ ratio, label, count }: { ratio: number; label: string; count: number }) {
  const pct = Math.round(ratio * 100);
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-32 shrink-0 truncate text-right text-foreground-secondary" title={label}>
        {label}
      </span>
      <div className="h-4 min-w-0 flex-1 overflow-hidden rounded bg-muted">
        <div
          className="h-full rounded bg-observation-generation"
          style={{ width: `${Math.max(pct, 1)}%` }}
        />
      </div>
      <span className="w-20 shrink-0 tabular-nums text-muted-foreground">
        {pct}% ({count})
      </span>
    </div>
  );
}

export default function ScoresPanel({
  onNavigate,
}: {
  onNavigate?: (section: "rules" | "runs" | "evaluators") => void;
} = {}) {
  const [evaluators, setEvaluators] = useState<EvaluatorWithLatest[]>([]);
  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [aggregates, setAggregates] = useState<ScoreAggregateRow[]>([]);
  const [categories, setCategories] = useState<ScoreCategoryCount[]>([]);
  const [recent, setRecent] = useState<Score[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [evaluatorId, setEvaluatorId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const opts = {
      evaluatorId: evaluatorId || undefined,
      sessionId: sessionId || undefined,
    };
    try {
      const [agg, cats, list, evaluatorList, sessionList] = await Promise.all([
        lfApi.scores.aggregate(opts),
        lfApi.scores.categories(opts),
        lfApi.scores.list({ ...opts, limit: 200 }),
        lfApi.evaluators.list(),
        lfApi.traces.sessions({ limit: 200 }),
      ]);
      setAggregates(agg);
      setCategories(cats);
      setRecent(list);
      setEvaluators(evaluatorList);
      setSessions(sessionList);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [evaluatorId, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const numericRows = useMemo(
    () => aggregates.filter((a) => a.data_type === "NUMERIC"),
    [aggregates],
  );
  const booleanRows = useMemo(
    () => aggregates.filter((a) => a.data_type === "BOOLEAN"),
    [aggregates],
  );
  const textRows = useMemo(() => aggregates.filter((a) => a.data_type === "TEXT"), [aggregates]);
  const totalScores = useMemo(() => aggregates.reduce((sum, a) => sum + a.count, 0), [aggregates]);

  const categoriesByName = useMemo(() => {
    const map = new Map<string, ScoreCategoryCount[]>();
    for (const c of categories) {
      const list = map.get(c.name) ?? [];
      list.push(c);
      map.set(c.name, list);
    }
    return map;
  }, [categories]);

  return (
    <div className="flex flex-col">
      <PageHeader
        title="评测结果"
        description="评测器在会话上跑出的分数。数值分看均值与极值，布尔分看命中率，分类分看占比。"
        actions={<Button onClick={() => void load()}>刷新</Button>}
      />

      {error ? (
        <div className="mb-3">
          <ErrorNote message={error} />
        </div>
      ) : null}
      {notice ? (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs text-foreground-secondary">
          <span className="flex-1">{notice}</span>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      <Card className="mb-3 grid grid-cols-3 gap-3 p-3">
        <Field label="按评测器筛选">
          <Select value={evaluatorId} onChange={(e) => setEvaluatorId(e.target.value)}>
            <option value="">全部评测器</option>
            {evaluators.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}（{e.type === "RULE" ? "规则型" : "LLM 型"}）
              </option>
            ))}
          </Select>
        </Field>
        <Field label="按会话筛选">
          <Select value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
            <option value="">全部会话</option>
            {sessions.map((s) => (
              <option key={s.session_id} value={s.session_id}>
                {s.session_id.slice(0, 12)}（{s.trace_count} 轮）
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex items-end">
          <span className="text-xs text-muted-foreground">
            共 {totalScores} 条分数 · {aggregates.length} 个分数名
          </span>
        </div>
      </Card>

      {loading ? (
        <Spinner />
      ) : aggregates.length === 0 ? (
        <Card className="flex flex-col gap-3 p-4">
          <span className="text-sm font-bold text-foreground">还没有评测结果</span>
          <p className="text-xs text-muted-foreground">
            评测的用法就三步，按顺序做一遍就有数据了：
          </p>
          <ol className="ml-4 list-decimal text-xs text-muted-foreground">
            <li>
              在 <span className="text-foreground-secondary">「评测器」</span> 里建一个评测器并保存版本。
              规则型不需要模型（例如：输出里是否包含某个关键词）；LLM 型由模型当裁判。
            </li>
            <li>
              在 <span className="text-foreground-secondary">「评测规则」</span> 里建一条规则，把上面的评测器挂上去。
              规则只负责"在哪些会话上跑、跑哪些评测器"。
            </li>
            <li>
              执行评测：可以在规则的「对会话执行评测」里批量跑，也可以在
              <span className="text-foreground-secondary">「任务」</span> 里对某个跑过的任务点「评测」。
              被测对象既可以是新跑的任务会话，也可以是你之前的任意历史对话。
            </li>
          </ol>
          <div className="flex gap-2">
            {onNavigate ? (
              <>
                <Button variant="primary" onClick={() => onNavigate("evaluators")}>
                  先去建评测器
                </Button>
                <Button onClick={() => onNavigate("rules")}>去建评测规则</Button>
                <Button onClick={() => onNavigate("runs")}>去任务页评测一次任务</Button>
              </>
            ) : null}
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {numericRows.length > 0 ? (
            <div>
              <h3 className="pb-2 text-xs font-bold text-foreground-secondary">数值分</h3>
              <Table>
                <thead>
                  <tr>
                    <Th>分数名</Th>
                    <Th className="w-20" align="right">
                      条数
                    </Th>
                    <Th className="w-24" align="right">
                      均值
                    </Th>
                    <Th className="w-24" align="right">
                      最小
                    </Th>
                    <Th className="w-24" align="right">
                      最大
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {numericRows.map((a) => (
                    <Tr key={a.name}>
                      <Td>{a.name}</Td>
                      <Td align="right">{a.count}</Td>
                      <Td align="right">{a.avg_value?.toFixed(3) ?? "—"}</Td>
                      <Td align="right">{a.min_value ?? "—"}</Td>
                      <Td align="right">{a.max_value ?? "—"}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : null}

          {booleanRows.length > 0 ? (
            <div>
              <h3 className="pb-2 text-xs font-bold text-foreground-secondary">布尔分（命中率）</h3>
              <Card className="flex flex-col gap-2 p-3">
                {booleanRows.map((a) => (
                  <Bar
                    key={a.name}
                    label={a.name}
                    count={a.count}
                    ratio={a.avg_value ?? 0}
                  />
                ))}
              </Card>
            </div>
          ) : null}

          {categoriesByName.size > 0 ? (
            <div>
              <h3 className="pb-2 text-xs font-bold text-foreground-secondary">分类分（占比）</h3>
              <div className="flex flex-col gap-3">
                {[...categoriesByName.entries()].map(([name, list]) => {
                  const total = list.reduce((sum, c) => sum + c.count, 0);
                  return (
                    <Card key={name} className="flex flex-col gap-2 p-3">
                      <span className="text-xs font-medium text-foreground-secondary">
                        {name}
                        <span className="ml-2 text-muted-foreground">共 {total} 条</span>
                      </span>
                      {list.map((c) => (
                        <Bar
                          key={`${name}-${c.string_value}`}
                          label={c.string_value ?? "(空)"}
                          count={c.count}
                          ratio={total > 0 ? c.count / total : 0}
                        />
                      ))}
                    </Card>
                  );
                })}
              </div>
            </div>
          ) : null}

          {textRows.length > 0 ? (
            <div>
              <h3 className="pb-2 text-xs font-bold text-foreground-secondary">
                文本分（仅计数，不聚合）
              </h3>
              <div className="flex flex-wrap gap-2">
                {textRows.map((a) => (
                  <Badge key={a.name} tone="info">
                    {a.name} · {a.count} 条
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}

          <div>
            <h3 className="pb-2 text-xs font-bold text-foreground-secondary">最近 {recent.length} 条明细</h3>
            <Table>
              <thead>
                <tr>
                  <Th>分数名</Th>
                  <Th className="w-28">取值</Th>
                  <Th className="w-24">类型</Th>
                  <Th className="w-40">会话</Th>
                  <Th>理由</Th>
                  <Th className="w-40">时间</Th>
                </tr>
              </thead>
              <tbody>
                {recent.map((s) => (
                  <Tr key={s.id}>
                    <Td>{s.name}</Td>
                    <Td>
                      <Badge
                        tone={
                          s.data_type === "BOOLEAN"
                            ? s.value
                              ? "success"
                              : "danger"
                            : s.data_type === "NUMERIC"
                              ? "info"
                              : "neutral"
                        }
                      >
                        {s.data_type === "BOOLEAN"
                          ? s.value
                            ? "命中"
                            : "未命中"
                          : (s.value ?? s.string_value ?? "—")}
                      </Badge>
                    </Td>
                    <Td className="text-[11px] text-muted-foreground">{s.data_type}</Td>
                    <Td>
                      <code className="text-[11px]">{s.session_id?.slice(0, 12) ?? "—"}</code>
                    </Td>
                    <Td>
                      <span className="text-[11px] text-foreground-secondary" title={s.comment ?? ""}>
                        {s.comment ?? "—"}
                      </span>
                    </Td>
                    <Td className="text-[11px] text-muted-foreground">{formatTime(s.timestamp)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}
