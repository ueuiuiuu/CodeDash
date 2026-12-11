/**
 * 评测结果面板
 *
 * 控制台里**唯一**触发评测的地方，也是**唯一**看结论的地方：
 *   1. 新建评测：给它起个名字，选一个会话集、勾评测器、选粒度 → 跑；
 *   2. 每次评测都是一条独立记录（不会覆盖上一次），左边列表里能看到历次评测；
 *   3. 选中一条记录，右边是**这一次**的整体结论 + 每个会话各自的结果。
 *
 * 为什么要有"名字"：同一个会话集会被评很多次（改了提示词、换了评测器之后各评一次），
 * 只靠 id 前缀没人认得出来是哪一次。
 *
 * 另外保留一个「全局总览」：不针对某次评测，而是把库里所有分数按类型聚合
 * （数值看均值、布尔看命中率、分类看占比），用来横向看某个评测器的长期表现。
 * 聚合方式按分数类型分开，因为它们的"有意义的聚合方式"本来就不同。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  UNASSIGNED_SET_ID,
  type EvalScope,
  type EvaluationRecord,
  type EvaluatorWithLatest,
  type Score,
  type ScoreAggregateRow,
  type ScoreCategoryCount,
  type SessionSetWithCounts,
  type TraceSessionSummary,
} from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  Badge,
  Button,
  Card,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Th,
  Tr,
  cn,
  formatTime,
} from "../ui-kit";
import EvaluationResults from "./EvaluationResults";

/** 一个横向条形，用宽度表达占比。不引图表库，这种程度的可视化用 div 更轻。 */
function Bar({ ratio, label, count }: { ratio: number; label: string; count: number }) {
  const pct = Math.round(ratio * 100);
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-32 shrink-0 truncate text-right text-foreground-secondary" title={label}>
        {label}
      </span>
      <div className="h-3 min-w-0 flex-1 overflow-hidden rounded bg-muted">
        <div
          className={cn(
            "h-full rounded",
            ratio >= 0.8 ? "bg-light-green" : ratio >= 0.5 ? "bg-light-yellow" : "bg-light-red",
          )}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
      <span className="w-24 shrink-0 tabular-nums text-muted-foreground">
        {pct}% · {count}
      </span>
    </div>
  );
}

/** 「全局总览」这个虚拟条目的 id（不是真实的评测记录） */
const GLOBAL_VIEW_ID = "__global__";

export default function ScoresPanel({
  onNavigate,
}: {
  onNavigate?: (section: "rules" | "runs" | "evaluators" | "traces", opts?: { sessionId?: string }) => void;
}) {
  // 评测记录
  const [records, setRecords] = useState<EvaluationRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>(GLOBAL_VIEW_ID);
  const [setFilter, setSetFilter] = useState("");
  const [sets, setSets] = useState<SessionSetWithCounts[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [evaluators, setEvaluators] = useState<EvaluatorWithLatest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 全局总览（不针对某次评测）
  const [globalEvaluatorId, setGlobalEvaluatorId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [aggregates, setAggregates] = useState<ScoreAggregateRow[]>([]);
  const [categories, setCategories] = useState<ScoreCategoryCount[]>([]);
  const [recent, setRecent] = useState<Score[]>([]);
  /** 跑完一次评测就 +1，让右边的结论视图重新拉数据 */
  const [resultsKey, setResultsKey] = useState(0);

  // 新建评测
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSetId, setNewSetId] = useState("");
  const [newEvaluatorIds, setNewEvaluatorIds] = useState<string[]>([]);
  const [newScope, setNewScope] = useState<EvalScope>("turn");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSummary, setCreateSummary] = useState<string | null>(null);

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setLoading(true);
      try {
        const [recordList, setList, unassigned, evaluatorList] = await Promise.all([
          lfApi.evaluations.list({ sessionSetId: setFilter || undefined, limit: 200 }),
          lfApi.sessionSets.list(),
          lfApi.runs.countUnassigned(),
          lfApi.evaluators.list(),
        ]);
        setRecords(recordList);
        setSets(setList);
        setUnassignedCount(unassigned);
        setEvaluators(evaluatorList);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setFilter],
  );

  /** 全局总览的数据（与评测记录无关） */
  const loadGlobal = useCallback(async () => {
    const opts = {
      evaluatorId: globalEvaluatorId || undefined,
      sessionId: sessionId || undefined,
    };
    try {
      const [agg, cats, list, sessionList] = await Promise.all([
        lfApi.scores.aggregate(opts),
        lfApi.scores.categories(opts),
        lfApi.scores.list({ ...opts, limit: 200 }),
        lfApi.traces.sessions({ limit: 200 }),
      ]);
      setAggregates(agg);
      setCategories(cats);
      setRecent(list);
      setSessions(sessionList);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [globalEvaluatorId, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (selectedId === GLOBAL_VIEW_ID) void loadGlobal();
  }, [selectedId, loadGlobal]);

  // 评测是逐个会话落分的，跑的时候持续推送；防抖后刷新列表
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const dispose = lfApi.runs.onChanged(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load({ silent: true }), 600);
    });
    return () => {
      dispose?.();
      if (timer) clearTimeout(timer);
    };
  }, [load]);

  const usableEvaluators = useMemo(() => evaluators.filter((e) => e.version_count > 0), [evaluators]);
  const selectedRecord = records.find((r) => r.id === selectedId) ?? null;

  const numericRows = useMemo(() => aggregates.filter((a) => a.data_type === "NUMERIC"), [aggregates]);
  const booleanRows = useMemo(() => aggregates.filter((a) => a.data_type === "BOOLEAN"), [aggregates]);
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

  // ---------- 操作 ----------

  const openCreate = () => {
    setNewName(`评测 ${new Date().toLocaleString("zh-CN", { hour12: false })}`);
    setNewSetId(setFilter || "");
    setNewEvaluatorIds([]);
    setNewScope("turn");
    setCreateError(null);
    setCreateSummary(null);
    setCreateOpen(true);
  };

  const createEvaluation = async () => {
    if (!newSetId) {
      setCreateError("先选一个会话集");
      return;
    }
    if (!newName.trim()) {
      setCreateError("评测要有名字");
      return;
    }
    if (newEvaluatorIds.length === 0) {
      setCreateError("至少勾一个评测器");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    setCreateSummary(null);
    try {
      const res = await lfApi.evaluations.create({
        sessionSetId: newSetId,
        name: newName.trim(),
        evaluatorIds: newEvaluatorIds,
        scope: newScope,
      });
      setCreateSummary(
        `「${res.name}」跑完：${res.memberCount} 个会话，实际评了 ${res.evaluatedCount} 个，` +
          `写入 ${res.scoreCount} 条分数${res.failureCount > 0 ? `，${res.failureCount} 条失败` : ""}，` +
          `耗时 ${(res.elapsedMs / 1000).toFixed(1)} 秒`,
      );
      await load({ silent: true });
      setSelectedId(res.evaluationId);
      setResultsKey((k) => k + 1);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreateBusy(false);
    }
  };

  const deleteEvaluation = async (evaluationId: string) => {
    if (!window.confirm("删除这条评测记录？它产出的分数会一起删掉（会话与追踪数据不受影响）。")) return;
    try {
      await lfApi.evaluations.remove(evaluationId);
      if (selectedId === evaluationId) setSelectedId(GLOBAL_VIEW_ID);
      await load({ silent: true });
      setNotice("评测记录已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col">
      <PageHeader
        title="评测结果"
        description="评测在这里新建，结论也在这里看：每次评测是一条有名字的独立记录，选中它能看到这次的整体结论与每个会话各自的结果。「全局总览」把库里所有分数按类型聚合。"
        actions={
          <>
            <Button onClick={() => void load()}>刷新</Button>
            <Button variant="primary" onClick={openCreate}>
              新建评测
            </Button>
          </>
        }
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

      <div className="flex min-h-0 gap-4">
        {/* 左：评测记录 */}
        <div className="flex w-72 shrink-0 flex-col gap-2">
          <Select
            className="w-full"
            value={setFilter}
            onChange={(e) => {
              setSetFilter(e.target.value);
              setSelectedId(GLOBAL_VIEW_ID);
            }}
          >
            <option value="">全部会话集</option>
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>

          {loading && records.length === 0 ? (
            <Spinner label="读取评测记录…" />
          ) : (
            <div className="flex flex-col gap-1">
              {records.length === 0 ? (
                <p className="px-1 py-2 text-[11px] text-muted-foreground">
                  还没有评测记录。点右上角「新建评测」，给它起个名字、选一个会话集跑一次。
                </p>
              ) : (
                records.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedId(r.id)}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-md border px-2.5 py-1.5 text-left",
                      selectedId === r.id
                        ? "border-primary-accent bg-accent/40"
                        : "border-border hover:bg-accent/30",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <Badge
                        tone={
                          r.status === "COMPLETED" ? "success" : r.status === "FAILED" ? "danger" : "info"
                        }
                      >
                        {r.status === "COMPLETED" ? "完成" : r.status === "FAILED" ? "失败" : "进行"}
                      </Badge>
                      <span className="truncate text-xs font-medium text-foreground">{r.name ?? "（未命名）"}</span>
                    </span>
                    <span className="truncate text-[10px] text-muted-foreground">
                      {r.session_set_id
                        ? (r.session_set_name ?? "（会话集已删除）")
                        : "独立评测（不属于任何会话集）"}
                      {r.score_names.length > 0 ? ` · ${r.score_names.slice(0, 2).join("、")}` : ""}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {formatTime(r.created_at)} · {r.score_count} 条分数
                    </span>
                  </button>
                ))
              )}
              <button
                type="button"
                onClick={() => setSelectedId(GLOBAL_VIEW_ID)}
                className={cn(
                  "mt-1 rounded-md border px-2.5 py-1.5 text-left text-xs",
                  selectedId === GLOBAL_VIEW_ID
                    ? "border-primary-accent bg-accent/40 text-foreground"
                    : "border-border text-foreground-secondary hover:bg-accent/30",
                )}
              >
                全局总览（所有分数）
              </button>
            </div>
          )}
        </div>

        {/* 右：结论 */}
        <div className="min-w-0 flex-1">
          {selectedRecord ? (
            <EvaluationResults
              key={selectedRecord.id}
              evaluationId={selectedRecord.id}
              refreshKey={resultsKey}
              onDelete={(id) => void deleteEvaluation(id)}
              onNavigateToTraces={
                onNavigate ? (sid) => onNavigate("traces", { sessionId: sid }) : undefined
              }
            />
          ) : selectedId !== GLOBAL_VIEW_ID ? (
            <p className="text-xs text-muted-foreground">这条评测记录已经不在了（可能刚被删掉）。</p>
          ) : (
            /* 全局总览 */
            <div className="flex flex-col gap-4">
              <Card className="grid grid-cols-2 gap-3 p-3">
                <Field label="按评测器筛选">
                  <Select
                    value={globalEvaluatorId}
                    onChange={(e) => setGlobalEvaluatorId(e.target.value)}
                  >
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
              </Card>

              <div className="text-xs text-muted-foreground">
                共 {totalScores} 条分数 · {aggregates.length} 个分数名
              </div>

              {aggregates.length === 0 ? (
                <Card className="flex flex-col gap-3 p-4">
                  <span className="text-sm font-bold text-foreground">还没有评测结果</span>
                  <ol className="ml-4 list-decimal text-xs text-muted-foreground">
                    <li>
                      在 <span className="text-foreground-secondary">「数据集」</span> 里准备一批输入。
                    </li>
                    <li>
                      在 <span className="text-foreground-secondary">「会话集」</span> 里点「从数据集跑一组」，
                      让这些输入各跑成一次对话。
                    </li>
                    <li>
                      回到这里点 <span className="text-foreground-secondary">「新建评测」</span>
                      ：起个名字、选那个会话集、勾上评测器，跑完就能看到结论。
                    </li>
                  </ol>
                  <div className="flex gap-2">
                    {onNavigate ? (
                      <>
                        <Button variant="primary" onClick={() => onNavigate("evaluators")}>
                          先去建评测器
                        </Button>
                        <Button onClick={() => onNavigate("runs")}>去会话集准备会话</Button>
                        <Button onClick={() => onNavigate("rules")}>去建评测规则</Button>
                      </>
                    ) : null}
                  </div>
                </Card>
              ) : (
                <>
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
                          <Bar key={a.name} label={a.name} count={a.count} ratio={a.avg_value ?? 0} />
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
                    <h3 className="pb-2 text-xs font-bold text-foreground-secondary">
                      最近 {recent.length} 条明细
                    </h3>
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
                              {s.value !== null
                                ? s.value
                                : s.string_value !== null && s.string_value !== undefined
                                  ? s.string_value
                                  : "—"}
                            </Td>
                            <Td>{s.data_type}</Td>
                            <Td className="text-[11px] text-muted-foreground">
                              {s.session_id ? (
                                <button
                                  type="button"
                                  className="text-link hover:underline"
                                  onClick={() =>
                                    onNavigate?.("traces", { sessionId: s.session_id ?? undefined })
                                  }
                                >
                                  {s.session_id.slice(0, 12)}
                                </button>
                              ) : (
                                "—"
                              )}
                            </Td>
                            <Td className="max-w-[280px] truncate text-[11px]" >
                              <span title={s.comment ?? ""}>{s.comment ?? "—"}</span>
                            </Td>
                            <Td className="text-[11px] text-muted-foreground">{formatTime(s.timestamp)}</Td>
                          </Tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 新建评测 */}
      <Modal
        open={createOpen}
        title="新建评测"
        onClose={() => setCreateOpen(false)}
        width={680}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>关闭</Button>
            <Button variant="primary" disabled={createBusy} onClick={() => void createEvaluation()}>
              {createBusy ? "评测中…" : "开始评测"}
            </Button>
          </>
        }
      >
        {createError ? <ErrorNote message={createError} /> : null}
        {createSummary ? (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground-secondary">
            {createSummary}
          </div>
        ) : null}
        <p className="text-[11px] text-muted-foreground">
          会把这个会话集里的每个会话各评一遍，分按会话落库；某几个会话失败不会中断整批。
          规则型评测器不花钱，LLM 型会真实调用模型。跑完这条评测会留在左边的记录列表里。
        </p>

        <Field label="评测名称" hint="必填。同一个会话集会评很多次，靠名字区分是哪一次">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} />
        </Field>
        <Field label="会话集" hint="一次评测针对一个会话集">
          <Select value={newSetId} onChange={(e) => setNewSetId(e.target.value)}>
            <option value="">请选择</option>
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.member_count} 个会话）
              </option>
            ))}
          </Select>
        </Field>
        {sets.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            还没有会话集。先到「会话集」页从数据集跑一组。{unassignedCount > 0 ? "（未归类的执行要先归入一个集才能评测）" : ""}
          </p>
        ) : null}

        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground-secondary">评测器</span>
          {usableEvaluators.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              还没有可用的评测器（需要有版本）。先到「评测器」页建一个。
            </p>
          ) : (
            usableEvaluators.map((ev) => {
              const checked = newEvaluatorIds.includes(ev.id);
              return (
                <label
                  key={ev.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm",
                    checked ? "border-primary-accent bg-accent/40" : "border-border hover:bg-accent/30",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setNewEvaluatorIds((prev) =>
                        checked ? prev.filter((id) => id !== ev.id) : [...prev, ev.id],
                      )
                    }
                  />
                  <span className="truncate">{ev.name}</span>
                  <Badge tone={ev.type === "RULE" ? "info" : "success"}>
                    {ev.type === "RULE" ? "规则型" : "LLM 型"}
                  </Badge>
                </label>
              );
            })
          )}
        </div>

        <Field
          label="评测粒度"
          hint="按步评（turn/generation）还是整段对话评（session）。会话来自数据集、要跟期望输出比的话，用 session"
        >
          <Select value={newScope} onChange={(e) => setNewScope(e.target.value as EvalScope)}>
            <option value="turn">每个 Turn（一次问答）</option>
            <option value="generation">每个模型调用</option>
            <option value="session">整段对话（一个对象）</option>
            <option value="both">Turn + 模型调用</option>
          </Select>
        </Field>
      </Modal>
    </div>
  );
}
