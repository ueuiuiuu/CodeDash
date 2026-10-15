/**
 * 任务面板（需求 3：新建 / 排队 / 执行 / 重跑 / 导出对话）
 *
 * 这里是"任务能看见过程"的落点。三条设计决定：
 *
 * 1. **执行是后台的，界面不阻塞**。`runs:execute` 立即返回，进度通过
 *    `langfuse:run-changed` 通知推送，面板收到就刷新。一个自动推进的任务
 *    可能跑几分钟，如果让 IPC 一直挂着，界面会卡在"执行中"且看不到任何中间过程。
 *
 * 2. **过程视图读的是落库的进度**（`runs.config_json.progress`），不是内存状态。
 *    所以刷新页面、甚至重启应用，历史任务的执行过程都还在。
 *    每轮记录了：发出去的指令、Agent 的产出、裁判的判定与下一步。
 *
 * 3. **支持自动推进**：跑完一轮后由裁判模型判断目标是否达成；
 *    没达成则由它写出发给 Agent 的下一条指令。停止条件有三个 ——
 *    裁判判定达成、达到最大轮数、超过总超时。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  RUN_STATUS_LABEL,
  parseJson,
  type AutoContinueOptions,
  type EvaluatorWithLatest,
  type EvalRunSummary,
  type Run,
  type RunProgressEntry,
  type RunStatus,
} from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import { agent } from "../../store/agent";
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
  formatDuration,
  formatTime,
  previewValue,
} from "../ui-kit";

const STATUS_TONE: Record<RunStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  PENDING: "neutral",
  RUNNING: "info",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELLED: "warning",
};

type RunConfigShape = {
  progress?: RunProgressEntry[];
  autoContinue?: AutoContinueOptions | null;
  evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null;
};

export default function RunsPanel({
  workspaceRoot,
  onNavigate,
}: {
  workspaceRoot: string;
  /** 跨面板跳转（任务 → 追踪 / 评测结果） */
  onNavigate?: (section: "traces" | "scores", opts?: { sessionId?: string }) => void;
}) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [evaluators, setEvaluators] = useState<EvaluatorWithLatest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [queueBusy, setQueueBusy] = useState(false);

  // 新建任务
  const [createOpen, setCreateOpen] = useState(false);
  const [newPrompt, setNewPrompt] = useState("");
  const [newWorkspace, setNewWorkspace] = useState(workspaceRoot);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoMaxIterations, setAutoMaxIterations] = useState(4);
  const [autoTimeoutMin, setAutoTimeoutMin] = useState(20);
  const [autoJudgeModel, setAutoJudgeModel] = useState("");
  const [autoCriteria, setAutoCriteria] = useState("");
  const [newEvaluatorId, setNewEvaluatorId] = useState("");
  const [newScope, setNewScope] = useState<"turn" | "generation" | "both">("turn");
  const [createError, setCreateError] = useState<string | null>(null);

  // 过程视图
  const [progressRunId, setProgressRunId] = useState<string | null>(null);

  // 单次评测
  const [evalRunId, setEvalRunId] = useState<string | null>(null);
  const [evalEvaluatorIds, setEvalEvaluatorIds] = useState<string[]>([]);
  const [evalScope, setEvalScope] = useState<"turn" | "generation" | "both">("turn");
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalSummary, setEvalSummary] = useState<EvalRunSummary | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<RunStatus | "">("");

  const loadRuns = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setLoading(true);
      try {
        const [runList, evaluatorList] = await Promise.all([
          lfApi.runs.list({ status: statusFilter || undefined, limit: 300 }),
          lfApi.evaluators.list(),
        ]);
        setRuns(runList);
        setEvaluators(evaluatorList.filter((e) => e.version_count > 0));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [statusFilter],
  );

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  /**
   * 订阅任务状态变化。后台执行时主进程会在每个关键节点推送一次
   * （建会话、每轮结束、裁判判定、最终状态），所以这里刷新就能看到过程在推进。
   *
   * 用 400ms 防抖：一轮结束时可能连续推几条（进度 + 状态 + 追踪更新），
   * 不防抖会在一瞬间打十几次 IPC。
   */
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const dispose = lfApi.runs.onChanged(() => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => void loadRuns({ silent: true }), 400);
    });
    return () => {
      dispose?.();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [loadRuns]);

  const progressRun = useMemo(
    () => runs.find((r) => r.id === progressRunId) ?? null,
    [runs, progressRunId],
  );
  const progressEntries = useMemo(
    () => parseJson<RunConfigShape | null>(progressRun?.config_json ?? null, null)?.progress ?? [],
    [progressRun],
  );

  const stats = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of runs) counts[r.status] = (counts[r.status] ?? 0) + 1;
    return counts;
  }, [runs]);

  const anyRunning = useMemo(() => runs.some((r) => r.status === "RUNNING"), [runs]);

  // ---------- 操作 ----------

  const createRun = async () => {
    const prompt = newPrompt.trim();
    if (!prompt) {
      setCreateError("提示词不能为空");
      return;
    }
    setCreateError(null);
    try {
      const autoContinue: AutoContinueOptions | null = autoEnabled
        ? {
            enabled: true,
            maxIterations: autoMaxIterations,
            timeoutMs: autoTimeoutMin * 60_000,
            judgeModel: autoJudgeModel.trim() || null,
            criteria: autoCriteria.trim() || null,
          }
        : null;

      const created = await lfApi.runs.create({
        kind: "SESSION",
        workspaceRoot: newWorkspace.trim() || workspaceRoot,
        prompt,
        config: {
          autoContinue,
          evaluateAfter: newEvaluatorId ? { evaluatorIds: [newEvaluatorId], scope: newScope } : null,
        },
      });
      setCreateOpen(false);
      setNewPrompt("");
      await loadRuns({ silent: true });
      // 建完立刻开跑：点"新建任务"的意图通常就是"现在执行"
      const res = await lfApi.runs.execute({ runId: created.id, autoContinue, evaluateAfter: null });
      if (!res.started) setNotice(res.reason ?? "任务未能启动");
      setProgressRunId(created.id);
      await loadRuns({ silent: true });
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    }
  };

  const execute = async (run: Run) => {
    const cfg = parseJson<RunConfigShape | null>(run.config_json, null);
    try {
      const res = await lfApi.runs.execute({
        runId: run.id,
        autoContinue: cfg?.autoContinue ?? null,
        evaluateAfter: null,
      });
      if (!res.started) {
        setError(res.reason ?? "任务未能启动");
      } else {
        setProgressRunId(run.id);
      }
      await loadRuns({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const executeQueue = async () => {
    setQueueBusy(true);
    try {
      const res = await lfApi.runs.executeQueue({ limit: 20 });
      setNotice(
        res.started
          ? `已开始串行执行 ${res.processed} 个待执行任务，下面是实时状态`
          : (res.reason ?? "队列未启动"),
      );
      await loadRuns({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueBusy(false);
    }
  };

  const rerun = async (run: Run) => {
    try {
      const cloned = await lfApi.runs.rerun(run.id);
      await loadRuns({ silent: true });
      if (cloned) setNotice("已克隆为一个新任务（保留了与原任务的血缘关系），点「执行」即可运行");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportConversation = async (run: Run) => {
    if (!run.session_id) {
      setError("这个任务还没有会话（未执行过），无法导出对话");
      return;
    }
    try {
      const { history } = await agent.getSessionHistory(run.session_id);
      const lines: string[] = [
        `# 任务对话导出`,
        ``,
        `- 任务 ID：\`${run.id}\``,
        `- 会话 ID：\`${run.session_id}\``,
        `- 工作区：\`${run.workspace_root ?? "(未设置)"}\``,
        `- 状态：${RUN_STATUS_LABEL[run.status]}`,
        `- 创建时间：${formatTime(run.created_at)}`,
        run.ended_at && run.started_at ? `- 执行耗时：${formatDuration(run.ended_at - run.started_at)}` : "",
        ``,
        `## 原始目标`,
        ``,
        "```",
        run.prompt ?? "(无)",
        "```",
        ``,
      ].filter((l) => l !== "");

      const cfg = parseJson<RunConfigShape | null>(run.config_json, null);
      if (cfg?.progress?.length) {
        lines.push(`## 自动推进过程`, ``);
        for (const p of cfg.progress) {
          if (p.turn) {
            lines.push(`### 第 ${p.turn} 轮`, ``);
            if (p.message) lines.push(`**发给 Agent 的指令**`, ``, "```", p.message, "```", ``);
            if (p.output) lines.push(`**Agent 的产出**`, ``, p.output, ``);
          }
          if (p.judge) {
            lines.push(
              `**裁判判定**：${p.judge.done ? "目标已达成" : "继续"}${p.judge.reason ? ` —— ${p.judge.reason}` : ""}`,
              ``,
            );
            if (p.judge.nextMessage) {
              lines.push(`**下一步指令**`, ``, "```", p.judge.nextMessage, "```", ``);
            }
          }
        }
      }

      lines.push(`## 完整对话记录`, ``);
      const turns = Array.isArray(history) ? history : [];
      turns.forEach((turn: any, index: number) => {
        lines.push(`### 第 ${index + 1} 轮对话`, ``);
        const messages = Array.isArray(turn?.messages) ? turn.messages : [];
        for (const msg of messages) {
          const role = msg?.role ?? "unknown";
          const content =
            typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content ?? "", null, 2);
          lines.push(`**${role}**`, ``, content, ``);
          if (msg?.tool_calls?.length) {
            lines.push("```json", JSON.stringify(msg.tool_calls, null, 2), "```", ``);
          }
        }
      });

      const res = await lfApi.writeExport(
        `run-${run.id.slice(0, 8)}.md`,
        lines.join("\n"),
        "conversations",
      );
      setNotice(`对话已导出：${res.path}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteRun = async (run: Run) => {
    if (!window.confirm("删除这条任务记录？会话与追踪数据不受影响。")) return;
    try {
      await lfApi.runs.remove(run.id);
      await loadRuns({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openEval = (run: Run) => {
    setEvalRunId(run.id);
    const cfg = parseJson<RunConfigShape | null>(run.config_json, null);
    setEvalEvaluatorIds(cfg?.evaluateAfter?.evaluatorIds ?? []);
    setEvalScope(cfg?.evaluateAfter?.scope ?? "turn");
    setEvalSummary(null);
    setEvalError(null);
  };

  const runEval = async () => {
    const run = runs.find((r) => r.id === evalRunId);
    if (!run) return;
    if (!run.session_id) {
      setEvalError("这个任务还没有会话（未执行过），没有可评测的内容");
      return;
    }
    if (evalEvaluatorIds.length === 0) {
      setEvalError("请至少选择一个评测器");
      return;
    }
    setEvalBusy(true);
    setEvalError(null);
    try {
      const res = await lfApi.eval.runOnSession({
        sessionId: run.session_id,
        evaluatorIds: evalEvaluatorIds,
        scope: evalScope,
      });
      setEvalSummary(res);
      setNotice(
        `评测完成：写入 ${res.scoreCount} 条分数${res.failureCount ? `（${res.failureCount} 条失败）` : ""}`,
      );
      await loadRuns({ silent: true });
    } catch (e) {
      setEvalError(e instanceof Error ? e.message : String(e));
    } finally {
      setEvalBusy(false);
    }
  };

  // ---------- 渲染 ----------

  return (
    <div className="flex flex-col">
      <PageHeader
        title="任务"
        description="给 Agent 一个目标，可以单轮执行，也可以开启自动推进：每轮结束后由裁判模型判断目标是否达成，没达成时它写下一步指令，直到达成、达到最大轮数或超时。过程与每一轮的原始输入输出都可查看。"
        actions={
          <>
            <Button onClick={() => void executeQueue()} disabled={queueBusy || anyRunning}>
              {anyRunning ? "有任务在执行" : queueBusy ? "启动中…" : "执行队列"}
            </Button>
            <Button onClick={() => void loadRuns()}>刷新</Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              新建任务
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
          <span className="flex-1 break-all">{notice}</span>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      <div className="mb-3 flex items-center gap-3 text-xs text-muted-foreground">
        <span>共 {runs.length} 条</span>
        {(["PENDING", "RUNNING", "COMPLETED", "FAILED"] as RunStatus[]).map((s) =>
          stats[s] ? (
            <span key={s} className="flex items-center gap-1">
              <Badge tone={STATUS_TONE[s]}>{RUN_STATUS_LABEL[s]}</Badge>
              {stats[s]}
            </span>
          ) : null,
        )}
        <div className="ml-auto flex items-center gap-2">
          <span>筛选</span>
          <Select
            className="w-32"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as RunStatus | "")}
          >
            <option value="">全部</option>
            <option value="PENDING">{RUN_STATUS_LABEL.PENDING}</option>
            <option value="RUNNING">{RUN_STATUS_LABEL.RUNNING}</option>
            <option value="COMPLETED">{RUN_STATUS_LABEL.COMPLETED}</option>
            <option value="FAILED">{RUN_STATUS_LABEL.FAILED}</option>
          </Select>
        </div>
      </div>

      {loading ? (
        <Spinner />
      ) : runs.length === 0 ? (
        <EmptyState
          title="还没有任务"
          description="新建一个任务：填一条目标、选一个工作区，开启自动推进后它会自己一轮轮做下去。"
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>目标</Th>
              <Th className="w-24">状态</Th>
              <Th className="w-20" align="right">
                轮次
              </Th>
              <Th className="w-40">创建时间</Th>
              <Th className="w-64">操作</Th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => {
              const cfg = parseJson<RunConfigShape | null>(run.config_json, null);
              const turns = cfg?.progress?.filter((p) => p.turn).length ?? 0;
              const lastJudge = cfg?.progress?.filter((p) => p.judge).slice(-1)[0]?.judge;
              return (
                <Tr key={run.id}>
                  <Td>
                    <span className="text-xs" title={run.prompt ?? ""}>
                      {previewValue(run.prompt, 70)}
                    </span>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {cfg?.autoContinue?.enabled ? (
                        <Badge tone="info">自动推进 ≤{cfg.autoContinue.maxIterations ?? 4} 轮</Badge>
                      ) : (
                        <Badge>单轮</Badge>
                      )}
                      {run.parent_run_id ? <Badge>重跑自 {run.parent_run_id.slice(0, 6)}</Badge> : null}
                      {lastJudge?.done ? <Badge tone="success">裁判判定已达成</Badge> : null}
                    </div>
                    {run.error ? (
                      <p className="mt-1 text-[11px] text-muted-foreground" title={run.error}>
                        {previewValue(run.error, 80)}
                      </p>
                    ) : null}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONE[run.status]}>{RUN_STATUS_LABEL[run.status]}</Badge>
                  </Td>
                  <Td align="right">{turns || "—"}</Td>
                  <Td className="text-[11px] text-muted-foreground">{formatTime(run.created_at)}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={run.status === "RUNNING"}
                        onClick={() => void execute(run)}
                      >
                        {run.status === "RUNNING" ? "执行中" : run.status === "PENDING" ? "执行" : "再执行"}
                      </Button>
                      <Button size="sm" onClick={() => setProgressRunId(run.id)}>
                        过程
                      </Button>
                      <Button size="sm" disabled={!run.session_id} onClick={() => openEval(run)}>
                        评测
                      </Button>
                      <Button
                        size="sm"
                        disabled={!run.session_id}
                        onClick={() => onNavigate?.("traces", { sessionId: run.session_id ?? undefined })}
                      >
                        追踪
                      </Button>
                      <Button size="sm" onClick={() => void rerun(run)}>
                        重跑
                      </Button>
                      <Button size="sm" disabled={!run.session_id} onClick={() => void exportConversation(run)}>
                        导出
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void deleteRun(run)}>
                        删除
                      </Button>
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}

      {/* 执行过程 */}
      <Modal
        open={progressRunId !== null}
        title="任务执行过程"
        onClose={() => setProgressRunId(null)}
        width={880}
        footer={
          <>
            <Button onClick={() => setProgressRunId(null)}>关闭</Button>
            {progressRun?.session_id ? (
              <Button
                onClick={() => {
                  onNavigate?.("traces", { sessionId: progressRun.session_id ?? undefined });
                  setProgressRunId(null);
                }}
              >
                在追踪中查看每一步的原始输入输出
              </Button>
            ) : null}
            {progressRun ? (
              <Button
                variant="primary"
                disabled={progressRun.status === "RUNNING"}
                onClick={() => {
                  void execute(progressRun);
                }}
              >
                {progressRun.status === "RUNNING" ? "执行中…" : "再执行一次"}
              </Button>
            ) : null}
          </>
        }
      >
        {progressRun ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone={STATUS_TONE[progressRun.status]}>
                {RUN_STATUS_LABEL[progressRun.status]}
              </Badge>
              {progressRun.started_at ? (
                <span className="text-muted-foreground">
                  已耗时 {formatDuration((progressRun.ended_at ?? Date.now()) - progressRun.started_at)}
                </span>
              ) : null}
              {progressRun.session_id ? (
                <code className="text-[11px] text-muted-foreground">
                  会话 {progressRun.session_id.slice(0, 12)}
                </code>
              ) : null}
            </div>

            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              <span className="text-muted-foreground">原始目标：</span>
              <span>{progressRun.prompt}</span>
            </div>

            {progressRun.error ? (
              <div className="rounded-md border border-border px-3 py-2 text-[11px] text-muted-foreground">
                <span className="font-medium">结束原因：</span>
                {progressRun.error}
              </div>
            ) : null}

            {progressEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {progressRun.status === "PENDING"
                  ? "任务还没开始执行。点上面的「再执行一次」。"
                  : "这次执行还没有记录到轮次。"}
              </p>
            ) : (
              <div className="flex max-h-[52vh] flex-col gap-3 overflow-auto pr-1">
                {progressEntries.map((entry, idx) => (
                  <div key={idx} className="flex flex-col gap-2">
                    {entry.turn ? (
                      <Card className="flex flex-col gap-2 p-3">
                        <div className="flex items-center gap-2">
                          <Badge tone="info">第 {entry.turn} 轮</Badge>
                          {entry.elapsedMs ? (
                            <span className="text-[11px] text-muted-foreground">
                              {formatDuration(entry.elapsedMs)}
                            </span>
                          ) : null}
                        </div>
                        <div>
                          <span className="text-[11px] font-medium text-foreground-secondary">
                            发给 Agent 的指令
                          </span>
                          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 text-[11px]">
                            {entry.message ?? ""}
                          </pre>
                        </div>
                        <div>
                          <span className="text-[11px] font-medium text-foreground-secondary">
                            Agent 的产出
                          </span>
                          <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 text-[11px]">
                            {entry.output || "(这一轮没有捕获到文本产出，去追踪页看完整执行树)"}
                          </pre>
                        </div>
                      </Card>
                    ) : null}

                    {entry.judge ? (
                      <div
                        className={cn(
                          "rounded-md border px-3 py-2 text-xs",
                          entry.judge.done
                            ? "border-border bg-light-green/20"
                            : entry.judge.error
                              ? "border-destructive/40 bg-destructive/10"
                              : "border-border bg-muted/40",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <Badge
                            tone={entry.judge.done ? "success" : entry.judge.error ? "danger" : "warning"}
                          >
                            {entry.judge.done ? "裁判：已达成" : entry.judge.error ? "裁判调用失败" : "裁判：继续"}
                          </Badge>
                          {entry.judge.reason ? (
                            <span className="text-muted-foreground">{entry.judge.reason}</span>
                          ) : null}
                        </div>
                        {entry.judge.nextMessage ? (
                          <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1 text-[11px]">
                            下一步：{entry.judge.nextMessage}
                          </pre>
                        ) : null}
                        {entry.judge.error ? (
                          <p className="mt-1 text-[11px] text-destructive">{entry.judge.error}</p>
                        ) : null}
                      </div>
                    ) : null}

                    {entry.error ? (
                      <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        {entry.error}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </>
        ) : null}
      </Modal>

      {/* 单次评测 */}
      <Modal
        open={evalRunId !== null}
        title="评测这次任务"
        onClose={() => setEvalRunId(null)}
        width={640}
        footer={
          <>
            <Button onClick={() => setEvalRunId(null)}>关闭</Button>
            {evalSummary ? (
              <Button
                onClick={() => {
                  onNavigate?.("scores");
                  setEvalRunId(null);
                }}
              >
                去看评测结果
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => void runEval()} disabled={evalBusy}>
              {evalBusy ? "评测中…" : "开始评测"}
            </Button>
          </>
        }
      >
        <p className="text-[11px] text-muted-foreground">
          会把这个任务产生的会话作为被评测对象。若该会话有追踪数据就用追踪里的每一步，
          没有则回退用会话历史里的轮次 —— 所以较早的、没有追踪数据的对话同样可以评测。
        </p>
        {evalError ? <ErrorNote message={evalError} /> : null}

        <Field label="评测粒度">
          <Select value={evalScope} onChange={(e) => setEvalScope(e.target.value as typeof evalScope)}>
            <option value="turn">每个 Turn（一次问答）—— 最常用</option>
            <option value="generation">每个模型调用</option>
            <option value="both">两者都跑</option>
          </Select>
        </Field>

        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground-secondary">选择评测器</span>
          {evaluators.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              还没有可用的评测器（需要有版本）。先到「评测器」页建一个。
            </p>
          ) : (
            evaluators.map((ev) => {
              const checked = evalEvaluatorIds.includes(ev.id);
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
                      setEvalEvaluatorIds((prev) =>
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

        {evalSummary ? (
          <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone="success">完成</Badge>
              <span>
                {evalSummary.evaluatorCount} 个评测器 × {evalSummary.targetCount} 个对象
              </span>
              <span>写入 {evalSummary.scoreCount} 条分数</span>
              <span>耗时 {(evalSummary.elapsedMs / 1000).toFixed(1)} 秒</span>
            </div>
            {evalSummary.failureCount > 0 ? (
              <div className="text-destructive">
                {evalSummary.failureCount} 条失败：
                <ul className="mt-1 list-disc pl-4">
                  {evalSummary.failures.map((f, i) => (
                    <li key={i} className="break-all">
                      「{f.scoreName}」{f.error}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* 新建任务 */}
      <Modal
        open={createOpen}
        title="新建任务"
        onClose={() => setCreateOpen(false)}
        width={720}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void createRun()}>
              创建并执行
            </Button>
          </>
        }
      >
        {createError ? <ErrorNote message={createError} /> : null}
        <Field label="目标" hint="会作为第一条用户消息发给 Agent。写清可验证的产出，裁判才能判断是否达成">
          <Textarea
            className="min-h-[110px]"
            value={newPrompt}
            onChange={(e) => setNewPrompt(e.target.value)}
            placeholder="例如：阅读 src 目录，找出所有没有错误处理的 fetch 调用，逐个补上 try/catch 并在 finally 里清理，最后给出一份改动清单"
          />
        </Field>
        <Field
          label="目标工作区"
          hint="Agent 在这个目录里干活。默认是 Langfuse 项目目录，通常你应该改成要操作的项目路径"
        >
          <Input value={newWorkspace} onChange={(e) => setNewWorkspace(e.target.value)} />
        </Field>

        <div className="flex flex-col gap-3 rounded-md border border-border p-3">
          <div className="flex items-center gap-2">
            <input
              id="auto-continue"
              type="checkbox"
              checked={autoEnabled}
              onChange={(e) => setAutoEnabled(e.target.checked)}
            />
            <label htmlFor="auto-continue" className="text-xs font-medium text-foreground-secondary">
              自动推进（每轮结束后由裁判模型决定是否继续，并写下一步指令）
            </label>
          </div>

          {autoEnabled ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <Field label="最多额外轮数" hint="不含第一轮">
                  <Input
                    type="number"
                    min="1"
                    max="20"
                    value={autoMaxIterations}
                    onChange={(e) => setAutoMaxIterations(Number(e.target.value) || 1)}
                  />
                </Field>
                <Field label="总超时（分钟）">
                  <Input
                    type="number"
                    min="1"
                    value={autoTimeoutMin}
                    onChange={(e) => setAutoTimeoutMin(Number(e.target.value) || 1)}
                  />
                </Field>
                <Field label="裁判模型" hint="留空用「设置」里的评测模型">
                  <Input
                    value={autoJudgeModel}
                    onChange={(e) => setAutoJudgeModel(e.target.value)}
                    placeholder="如 gpt-4o-mini"
                  />
                </Field>
              </div>
              <Field
                label="额外完成标准"
                hint="写给裁判看。例如「必须给出可运行的代码」或「必须列出所有改动文件」"
              >
                <Textarea
                  className="min-h-[60px]"
                  value={autoCriteria}
                  onChange={(e) => setAutoCriteria(e.target.value)}
                />
              </Field>
            </>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              关闭后只跑一轮：发一次目标、拿一次产出就结束。
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="跑完后自动评测" hint="可选，需要先在「评测器」里建好">
            <Select value={newEvaluatorId} onChange={(e) => setNewEvaluatorId(e.target.value)}>
              <option value="">不评测</option>
              {evaluators.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}（{e.type === "RULE" ? "规则型" : "LLM 型"}）
                </option>
              ))}
            </Select>
          </Field>
          <Field label="评测粒度">
            <Select
              value={newScope}
              onChange={(e) => setNewScope(e.target.value as "turn" | "generation" | "both")}
            >
              <option value="turn">每个 Turn</option>
              <option value="generation">每个模型调用</option>
              <option value="both">两者都跑</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}
