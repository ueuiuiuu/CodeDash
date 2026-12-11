/**
 * 评测规则面板（需求 2 的规则部分 + 需求 4 的打分入口）
 *
 * 一条规则 = 「在哪些会话上跑」+「跑哪些评测器」。
 *
 *   - filter：按工作区筛选，并限制一次最多跑多少个会话（防止误点把几百个会话全跑了）
 *   - assignments：挂多个评测器（挂载幂等，重复挂载只更新变量映射）
 *   - 立即执行：把"规则匹配到的会话"或"手动勾选的会话"交给评测引擎，
 *     引擎按 scope（每个 Turn / 每个模型调用）构造被评测对象并写分
 *
 * sampling 与 delay 目前只作为规则定义的一部分保存并被引擎读取（用于将来的
 * 自动触发），手工执行时不受采样影响 —— 按钮点了就应当真的跑，否则会让人以为坏了。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  parseJson,
  type EvalRunSummary,
  type EvaluatorWithLatest,
  type RuleWithEvaluators,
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
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Textarea,
  Th,
  Tr,
  cn,
  formatTime,
} from "../ui-kit";

/** 规则 filter 的结构。存成 JSON 但用表单编辑，避免让用户手写查询语法。 */
type RuleFilter = {
  /** 只跑这个工作区下的会话；留空表示不限 */
  workspaceRoot?: string;
  /** 一次最多跑多少个会话（按最近活跃排序） */
  sessionLimit?: number;
};

export default function RulesPanel({
  onNavigate,
}: {
  onNavigate?: (section: "scores" | "evaluators") => void;
} = {}) {
  const [rules, setRules] = useState<RuleWithEvaluators[]>([]);
  const [evaluators, setEvaluators] = useState<EvaluatorWithLatest[]>([]);
  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 规则编辑
  const [name, setName] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [targetObject, setTargetObject] = useState("session");
  const [filter, setFilter] = useState<RuleFilter>({});
  const [sampling, setSampling] = useState(1);
  const [delay, setDelay] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);

  // 执行
  const [runOpen, setRunOpen] = useState(false);
  const [runScope, setRunScope] = useState<"turn" | "generation" | "both">("turn");
  const [runUseRuleFilter, setRunUseRuleFilter] = useState(true);
  const [runSelectedSessions, setRunSelectedSessions] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<EvalRunSummary | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const selected = useMemo(
    () => rules.find((r) => r.id === selectedId) ?? null,
    [rules, selectedId],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ruleList, evaluatorList, sessionList] = await Promise.all([
        lfApi.rules.list(),
        lfApi.evaluators.list(),
        lfApi.traces.sessions({ limit: 200 }),
      ]);
      setRules(ruleList);
      setEvaluators(evaluatorList);
      setSessions(sessionList);
      setSelectedId((prev) => (prev && ruleList.some((r) => r.id === prev) ? prev : (ruleList[0]?.id ?? null)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!selected) return;
    setName(selected.name);
    setStatus(selected.status);
    setTargetObject(selected.target_object);
    setFilter(parseJson<RuleFilter>(selected.filter, {}));
    setSampling(selected.sampling);
    setDelay(selected.delay);
    setFormError(null);
  }, [selected]);

  /** 按当前规则匹配出的会话 */
  const matchedSessions = useMemo(() => {
    const limit = filter.sessionLimit && filter.sessionLimit > 0 ? filter.sessionLimit : sessions.length;
    return sessions
      .filter((s) => (filter.workspaceRoot ? s.workspace_root === filter.workspaceRoot : true))
      .slice(0, limit);
  }, [sessions, filter]);

  const ruleEvaluatorIds = useMemo(
    () => (selected?.evaluators ?? []).map((a) => a.evaluator_id),
    [selected],
  );

  // ---------- 规则 CRUD ----------

  const createRule = async () => {
    try {
      const created = await lfApi.rules.create({
        name: `新规则 ${new Date().toLocaleString()}`,
        targetObject: "session",
        filter: {},
        sampling: 1,
      });
      await loadAll();
      setSelectedId(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const saveRule = async () => {
    if (!selected) return;
    if (!name.trim()) {
      setFormError("规则名称不能为空");
      return;
    }
    if (sampling < 0 || sampling > 1) {
      setFormError("采样比例必须在 0 到 1 之间");
      return;
    }
    setFormError(null);
    try {
      await lfApi.rules.update(selected.id, {
        name: name.trim(),
        status,
        targetObject,
        filter,
        sampling,
        delay: Number.isFinite(delay) ? delay : 0,
      });
      await loadAll();
      setNotice("规则已保存");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteRule = async (target: RuleWithEvaluators) => {
    if (!window.confirm(`删除规则「${target.name}」？已产出的分数不受影响。`)) return;
    try {
      await lfApi.rules.remove(target.id);
      await loadAll();
      setNotice("已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleEvaluator = async (evaluatorId: string) => {
    if (!selected) return;
    const assigned = ruleEvaluatorIds.includes(evaluatorId);
    try {
      if (assigned) {
        await lfApi.rules.unassign(selected.id, evaluatorId);
      } else {
        await lfApi.rules.assign(selected.id, evaluatorId);
      }
      await loadAll();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---------- 执行 ----------

  const openRun = () => {
    setRunUseRuleFilter(true);
    setRunSelectedSessions(matchedSessions.map((s) => s.session_id));
    setRunResult(null);
    setRunError(null);
    setRunOpen(true);
  };

  const runNow = async () => {
    if (!selected) return;
    const sessionIds = runUseRuleFilter ? matchedSessions.map((s) => s.session_id) : runSelectedSessions;
    if (sessionIds.length === 0) {
      setRunError("没有选中任何会话");
      return;
    }
    if (ruleEvaluatorIds.length === 0) {
      setRunError("这条规则还没有挂任何评测器");
      return;
    }

    setRunning(true);
    setRunError(null);
    setRunResult(null);
    try {
      // 串行跑：评测要打 LLM（如果含 LLM 型），并发跑很容易触发限流。
      // 这里逐个会话调用引擎，每个会话内部再逐条评测。
      let total: EvalRunSummary | null = null;
      const failures: EvalRunSummary["failures"] = [];
      let scoreCount = 0;
      let targetCount = 0;
      let failureCount = 0;
      let lastRunId = "";
      let elapsed = 0;

      for (const sessionId of sessionIds) {
        const res = await lfApi.eval.runOnSession({
          sessionId,
          evaluatorIds: ruleEvaluatorIds,
          scope: runScope,
          ruleId: selected.id,
        });
        lastRunId = res.runId;
        scoreCount += res.scoreCount;
        targetCount += res.targetCount;
        failureCount += res.failureCount;
        elapsed += res.elapsedMs;
        failures.push(...res.failures);
      }

      total = {
        runId: lastRunId,
        targetCount,
        evaluatorCount: ruleEvaluatorIds.length,
        scoreCount,
        failureCount,
        failures: failures.slice(0, 20),
        elapsedMs: elapsed,
        status: failureCount > 0 ? "COMPLETED" : "COMPLETED",
      };
      setRunResult(total);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  // ---------- 渲染 ----------

  return (
    <div className="flex flex-col">
      <PageHeader
        title="评测规则"
        description="一条规则决定「在哪些会话上跑」以及「跑哪些评测器」。配置好之后可以立即对已保存的会话执行打分。"
        actions={
          <>
            <Button onClick={() => void loadAll()}>刷新</Button>
            <Button variant="primary" onClick={() => void createRule()}>
              新建规则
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
        {/* 左：规则列表 */}
        <div className="flex w-60 shrink-0 flex-col gap-2">
          {loading ? (
            <Spinner />
          ) : rules.length === 0 ? (
            <EmptyState title="还没有评测规则" description="新建一条，挂上评测器，就能对会话打分了。" />
          ) : (
            rules.map((r) => (
              <Card
                key={r.id}
                className={cn(
                  "cursor-pointer p-3 transition-colors",
                  r.id === selectedId ? "border-primary-accent ring-1 ring-ring" : "hover:bg-accent/50",
                )}
              >
                <div onClick={() => setSelectedId(r.id)}>
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium" title={r.name}>
                      {r.name}
                    </span>
                    <Badge tone={r.status === "ACTIVE" ? "success" : "neutral"}>
                      {r.status === "ACTIVE" ? "启用" : "停用"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-foreground-tertiary">
                    {r.evaluators.length} 个评测器 · 采样 {Math.round(r.sampling * 100)}%
                  </p>
                </div>
              </Card>
            ))
          )}
        </div>

        {/* 右：编辑器 */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {!selected ? (
            <EmptyState title="未选择规则" description="从左侧选择一条，或先新建。" />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  匹配到 {matchedSessions.length} 个会话（共 {sessions.length} 个）
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <Button size="sm" variant="primary" onClick={openRun} disabled={ruleEvaluatorIds.length === 0}>
                    对会话执行评测
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void deleteRule(selected)}>
                    删除规则
                  </Button>
                </div>
              </div>

              {formError ? <ErrorNote message={formError} /> : null}
              {ruleEvaluatorIds.length === 0 ? (
                <div className="rounded-md border border-warning/40 bg-light-yellow/20 px-3 py-2 text-xs text-dark-yellow">
                  这条规则还没有挂评测器，无法执行。请在下面勾选至少一个。
                </div>
              ) : null}

              <Card className="flex flex-col gap-3 p-4">
                <span className="text-xs font-bold text-foreground-secondary">规则定义</span>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="名称">
                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="状态">
                    <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="ACTIVE">启用</option>
                      <option value="INACTIVE">停用</option>
                    </Select>
                  </Field>
                  <Field label="目标对象">
                    <Select value={targetObject} onChange={(e) => setTargetObject(e.target.value)}>
                      <option value="session">会话（一次对话）</option>
                      <option value="trace">单轮（一个 Turn）</option>
                    </Select>
                  </Field>
                  <Field label="采样比例" hint="0~1。仅影响将来的自动触发，手工执行不受影响">
                    <Input
                      type="number"
                      step="0.1"
                      min="0"
                      max="1"
                      value={sampling}
                      onChange={(e) => setSampling(Number(e.target.value))}
                    />
                  </Field>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <Field label="只跑这个工作区" hint="留空表示不限">
                    <Input
                      value={filter.workspaceRoot ?? ""}
                      onChange={(e) =>
                        setFilter({ ...filter, workspaceRoot: e.target.value.trim() || undefined })
                      }
                      placeholder="/path/to/project"
                    />
                  </Field>
                  <Field label="一次最多跑多少个会话" hint="按最近活跃排序，防止误点跑几百个">
                    <Input
                      type="number"
                      min="1"
                      value={filter.sessionLimit ?? 20}
                      onChange={(e) =>
                        setFilter({ ...filter, sessionLimit: Number(e.target.value) || undefined })
                      }
                    />
                  </Field>
                </div>

                <Field label="延迟（毫秒）" hint="仅记录，供将来的自动触发使用">
                  <Input type="number" value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
                </Field>

                <div className="flex gap-2">
                  <Button variant="primary" onClick={() => void saveRule()}>
                    保存规则
                  </Button>
                </div>
              </Card>

              <Card className="flex flex-col gap-2 p-4">
                <span className="text-xs font-bold text-foreground-secondary">
                  挂载的评测器（{ruleEvaluatorIds.length}）
                </span>
                {evaluators.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    还没有评测器。先到「评测器」页建一个再来挂。
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {evaluators.map((ev) => {
                      const assigned = ruleEvaluatorIds.includes(ev.id);
                      const usable = ev.version_count > 0;
                      return (
                        <label
                          key={ev.id}
                          className={cn(
                            "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm",
                            assigned ? "border-primary-accent bg-accent/40" : "border-border hover:bg-accent/30",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={assigned}
                            onChange={() => void toggleEvaluator(ev.id)}
                          />
                          <span className="truncate">{ev.name}</span>
                          <Badge tone={ev.type === "RULE" ? "info" : "success"}>
                            {ev.type === "RULE" ? "规则型" : "LLM 型"}
                          </Badge>
                          {!usable ? <Badge tone="warning">无版本，执行会失败</Badge> : null}
                        </label>
                      );
                    })}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      </div>

      {/* 执行对话框 */}
      <Modal
        open={runOpen}
        title="对已保存会话执行评测"
        onClose={() => setRunOpen(false)}
        width={720}
        footer={
          <>
            <Button onClick={() => setRunOpen(false)}>关闭</Button>
            <Button variant="primary" onClick={() => void runNow()} disabled={running}>
              {running ? "评测中…" : "开始评测"}
            </Button>
          </>
        }
      >
        <Field label="评测粒度">
          <Select value={runScope} onChange={(e) => setRunScope(e.target.value as typeof runScope)}>
            <option value="turn">每个 Turn（一次问答）—— 最常用</option>
            <option value="generation">每个模型调用</option>
            <option value="both">两者都跑</option>
          </Select>
        </Field>

        <Field label="会话来源">
          <Select
            value={runUseRuleFilter ? "rule" : "manual"}
            onChange={(e) => setRunUseRuleFilter(e.target.value === "rule")}
          >
            <option value="rule">
              按规则匹配（{matchedSessions.length} 个）
            </option>
            <option value="manual">手动勾选（已选 {runSelectedSessions.length} 个）</option>
          </Select>
        </Field>

        {!runUseRuleFilter ? (
          <div className="max-h-64 overflow-auto rounded-md border border-border">
            <Table>
              <thead>
                <tr>
                  <Th className="w-10" />
                  <Th>会话</Th>
                  <Th className="w-24">轮数</Th>
                  <Th className="w-40">最近活跃</Th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => {
                  const checked = runSelectedSessions.includes(s.session_id);
                  return (
                    <Tr key={s.session_id}>
                      <Td>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setRunSelectedSessions((prev) =>
                              checked
                                ? prev.filter((id) => id !== s.session_id)
                                : [...prev, s.session_id],
                            )
                          }
                        />
                      </Td>
                      <Td>
                        <code className="text-[11px]">{s.session_id.slice(0, 12)}</code>
                      </Td>
                      <Td>{s.trace_count}</Td>
                      <Td className="text-[11px] text-muted-foreground">{formatTime(s.last_ts)}</Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        ) : null}

        {runError ? <ErrorNote message={runError} /> : null}

        {runResult ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone="success">评测完成</Badge>
              <span>
                {runResult.evaluatorCount} 个评测器 × {runResult.targetCount} 个评测对象
              </span>
              <span>写入 {runResult.scoreCount} 条分数</span>
              <span>耗时 {(runResult.elapsedMs / 1000).toFixed(1)} 秒</span>
            </div>
            {runResult.failureCount > 0 ? (
              <div className="text-destructive">
                {runResult.failureCount} 条失败（前 {runResult.failures.length} 条如下）
                <ul className="mt-1 list-disc pl-4">
                  {runResult.failures.map((f, i) => (
                    <li key={i} className="break-all">
                      「{f.scoreName}」{f.traceId ? ` @ ${f.traceId.slice(0, 8)}` : ""}：{f.error}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <span className="text-muted-foreground">
              到「评测结果」页可以看聚合，或在「追踪」页的单条 trace 上看到评分徽章。
            </span>
            {onNavigate ? (
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={() => onNavigate("scores")}>
                  去看评测结果
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
