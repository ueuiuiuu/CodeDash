/**
 * 追踪面板（需求 4 的分析部分）
 *
 * 这个面板是"融合"的落点：**渲染的是 Langfuse 自己的组件**，数据来自我们的 SQLite。
 *
 *   - 观测树     `@/src/features/traces/components/TraceTree`
 *                内部是 VirtualizedTree + VirtualizedTreeNodeWrapper + SpanContent，
 *                带耗时 / token / 成本 / 评分徽章，虚拟滚动处理深层树
 *   - 输入输出   `@/src/features/traces/components/IOPreview/IOPreview`
 *                会按内容自动在「美化视图（ChatML 对话渲染）」和「JSON 树」之间路由
 *   - 状态容器   `TraceDataProvider` / `ViewPreferencesProvider` /
 *                `SelectionProvider` / `SearchProvider` / `JsonExpansionProvider`
 *
 * 唯一没有沿用上游的地方是**取数**：上游这些组件走 tRPC 查询，这里换成三段 IPC
 * （会话列表 → trace 列表 → observation 列表），并用 data/mappers.ts 把行转成
 * Langfuse 的领域类型。所以整个文件里没有任何"自己画的追踪 UI"。
 *
 * 需要 Provider 的几个原因（都是上游的硬约束，不是可选的包装）：
 *   - QueryParamProvider：SelectionContext 用 use-query-params 存选中节点与视图偏好
 *   - ViewPreferencesProvider 必须在 TraceDataProvider 之外（后者从中读层级过滤设置）
 *   - JsonExpansionProvider：高级 JSON 查看器的展开状态要跨节点复用
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { QueryParamProvider } from "use-query-params";
import { WindowHistoryAdapter } from "use-query-params/adapters/window";

import { ViewPreferencesProvider } from "@/src/features/traces/contexts/ViewPreferencesContext";
import { JsonExpansionProvider } from "@/src/features/traces/contexts/JsonExpansionContext";
import { SearchProvider } from "@/src/features/traces/contexts/SearchContext";
import { TraceDataProvider } from "@/src/features/traces/contexts/TraceDataContext";
import { SelectionProvider, useSelection } from "@/src/features/traces/contexts/SelectionContext";
import { ScoreCacheProvider } from "@/src/features/scores/contexts/ScoreCacheContext";
import { CorrectionCacheProvider } from "@/src/features/corrections/contexts/CorrectionCacheContext";
import { TraceTree } from "@/src/features/traces/components/TraceTree";
import { IOPreview } from "@/src/features/traces/components/IOPreview/IOPreview";
import { Skeleton } from "@/src/components/ui/skeleton";
import { cn } from "@/src/utils/tailwind";

import type { Observation, Trace, TraceSessionSummary } from "../../store/langfuse-types";
import type { ObservationReturnTypeWithMetadata } from "@/src/server/api/routers/traces";
import type { WithStringifiedMetadata } from "@/src/utils/clientSideDomainTypes";
import type { ScoreDomain } from "@langfuse/shared";
import { lfApi } from "../data/api";
import {
  toLangfuseObservation,
  toLangfuseScore,
  toLangfuseTrace,
  type LangfuseTraceLike,
} from "../data/mappers";
import { Badge, Button, Card, EmptyState, ErrorNote, Spinner, formatDuration, formatTime } from "../ui-kit";
import TraceCanvas from "./TraceCanvas";

/** 树上的 trace 节点 id 约定，与上游 treeBuilding 的 traceNodeId 保持一致 */
const traceNodeId = (traceId: string) => `trace-${traceId}`;

export default function TracesPanel({
  focusSessionId,
  onFocusHandled,
}: {
  /** 由其他面板跳转过来时要定位的会话 */
  focusSessionId?: string | null;
  onFocusHandled?: () => void;
} = {}) {
  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [traces, setTraces] = useState<Trace[]>([]);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * 树看单个 turn 的细节，画布看整体分布。两者是互补视角，不是二选一的功能，
   * 所以做成同一个面板里的切换，而不是拆成两个导航项（拆开会让用户到处找）。
   */
  const [viewMode, setViewMode] = useState<"tree" | "canvas">("tree");

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await lfApi.traces.sessions({ limit: 200 });
      setSessions(list);
      setSessionId((prev) => (prev && list.some((s) => s.session_id === prev) ? prev : (list[0]?.session_id ?? null)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  /**
   * agent-core 每完成一轮会把观测树上报给主进程，主进程广播 langfuse:trace-changed。
   * 这里监听它并刷新会话列表 —— 否则用户跑完一轮回到追踪页，看到的还是旧列表，
   * 会误以为采集没生效。
   */
  useEffect(() => {
    const dispose = window.udash?.onLangfuseTraceChanged?.(() => {
      void loadSessions();
    });
    return () => dispose?.();
  }, [loadSessions]);

  /**
   * 从其他面板跳转过来时定位到指定会话（例如任务面板点「追踪」）。
   *
   * 关键点：**没有追踪数据不该只是一个错误提示**。追踪采集是后加的能力，
   * 早于它产生的会话本来就不可能有追踪数据；直接报错等于告诉用户"这个功能你用不了"。
   * 所以这里把会话记为"可补建"，界面上给出补建入口 —— 从 agent-core 的会话记录
   * 重建出树与画布能用的数据。
   */
  const [missingTraceSessionId, setMissingTraceSessionId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusSessionId) return;
    if (sessions.length === 0) return;
    if (!sessions.some((s) => s.session_id === focusSessionId)) {
      setMissingTraceSessionId(focusSessionId);
      onFocusHandled?.();
      return;
    }
    setSessionId(focusSessionId);
    setMissingTraceSessionId(null);
    onFocusHandled?.();
  }, [focusSessionId, sessions, onFocusHandled]);

  const [backfilling, setBackfilling] = useState(false);
  const backfillMissing = async () => {
    if (!missingTraceSessionId) return;
    setBackfilling(true);
    try {
      const res = await lfApi.traces.backfill(missingTraceSessionId);
      setNotice(res.message);
      await loadSessions();
      // 补建成功后直接定位过去，省一步操作
      if (res.turns > 0) setSessionId(missingTraceSessionId);
      setMissingTraceSessionId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBackfilling(false);
    }
  };

  useEffect(() => {
    if (!sessionId) {
      setTraces([]);
      setTraceId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await lfApi.traces.list({ sessionId, limit: 500 });
        if (cancelled) return;
        setTraces(list);
        setTraceId((prev) => (prev && list.some((t) => t.id === prev) ? prev : (list[0]?.id ?? null)));
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!traceId) {
      setObservations([]);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    void (async () => {
      try {
        const list = await lfApi.traces.observations(traceId);
        if (!cancelled) setObservations(list);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [traceId]);

  const activeTrace = useMemo(
    () => traces.find((t) => t.id === traceId) ?? null,
    [traces, traceId],
  );

  const activeSession = useMemo(
    () => sessions.find((s) => s.session_id === sessionId) ?? null,
    [sessions, sessionId],
  );

  if (loading) return <Spinner label="加载追踪数据…" />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 pb-3">
        <h1 className="text-base font-bold text-foreground">追踪</h1>
        <span className="text-xs text-muted-foreground">
          共 {sessions.length} 个已记录会话。树、时间轴与输入输出视图均复用 Langfuse 的组件。
        </span>
        <div className="ml-auto flex items-center gap-1">
          {/* 树 / 画布：同一份数据的两个视角 */}
          <Button
            size="sm"
            variant={viewMode === "tree" ? "primary" : "secondary"}
            onClick={() => setViewMode("tree")}
          >
            执行树
          </Button>
          <Button
            size="sm"
            variant={viewMode === "canvas" ? "primary" : "secondary"}
            onClick={() => setViewMode("canvas")}
          >
            分析画布
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void loadSessions()}>
            刷新
          </Button>
        </div>
      </div>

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

      {missingTraceSessionId ? (
        <Card className="mb-3 flex flex-col gap-2 p-4">
          <span className="text-sm font-bold text-foreground">这个会话还没有追踪数据</span>
          <p className="text-xs text-muted-foreground">
            会话 <code>{missingTraceSessionId.slice(0, 12)}</code> 在追踪采集上线之前就存在，
            所以从来没有被采集过。可以从 agent-core 的会话记录把它的轮次**重建**成追踪数据，
            之后就能看执行树、看画布、也能走追踪路径被评测。
          </p>
          <p className="text-[11px] text-muted-foreground">
            需要说明的是：重建的数据信息量低于真实采集 —— 历史记录里没有每步的起止时间、
            没有 token 用量与成本，这些字段会留空而不是填估算值。所以重建出来的记录会带上
            「合成」标记，画布上也不会出现假的耗时与成本。
          </p>
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => void backfillMissing()} disabled={backfilling}>
              {backfilling ? "重建中…" : "从会话记录重建追踪数据"}
            </Button>
            <Button onClick={() => setMissingTraceSessionId(null)}>不用了</Button>
          </div>
        </Card>
      ) : null}

      {sessions.length === 0 ? (
        <EmptyState
          title="还没有追踪数据"
          description="追踪数据由 agent-core 在每个 Turn 结束时写入。先在任意项目里跑一轮对话，回到这里就能看到执行树；也可以在「设置」里检查该项目的采集开关是否被关掉了。"
        />
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          {/* 会话列表 */}
          <div className="flex w-52 shrink-0 flex-col gap-1 overflow-auto rounded-lg border border-border bg-card p-1.5">
            {sessions.map((s) => (
              <button
                key={s.session_id}
                type="button"
                onClick={() => setSessionId(s.session_id)}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors",
                  s.session_id === sessionId
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:bg-accent/60",
                )}
              >
                <span className="w-full truncate font-mono text-[11px]" title={s.session_id}>
                  {s.session_id.slice(0, 8)}
                </span>
                <span className="flex items-center gap-1.5 text-[10px] opacity-80">
                  <span>{s.trace_count} 轮</span>
                  <span>·</span>
                  <span>{s.observation_count} 步</span>
                </span>
                <span className="text-[10px] opacity-60">{formatTime(s.last_ts)}</span>
              </button>
            ))}
          </div>

          {/* 该会话下的 trace（= 一个 Turn）—— 只在树视图里需要 */}
          {viewMode === "tree" ? (
            <div className="flex w-56 shrink-0 flex-col gap-1 overflow-auto rounded-lg border border-border bg-card p-1.5">
              {traces.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">该会话没有 trace</p>
              ) : (
                traces.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTraceId(t.id)}
                    className={cn(
                      "flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors",
                      t.id === traceId
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:bg-accent/60",
                    )}
                  >
                    <span className="w-full truncate text-xs" title={t.name ?? t.id}>
                      {t.name ?? "(未命名)"}
                    </span>
                    <span className="text-[10px] opacity-60">{formatTime(t.timestamp)}</span>
                  </button>
                ))
              )}
            </div>
          ) : null}

          {/* 详情区：树视图渲染 Langfuse 组件，画布视图渲染聚合图表 */}
          {viewMode === "canvas" ? (
            <div className="flex min-w-0 flex-1 flex-col overflow-auto rounded-lg border border-border bg-background p-3">
              <TraceCanvas
                sessionId={sessionId}
                sessionLabel={activeSession ? `会话 ${activeSession.session_id.slice(0, 12)}` : undefined}
              />
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background">
            {!activeTrace ? (
              <div className="p-4 text-xs text-muted-foreground">选择一条 trace 查看执行树</div>
            ) : detailLoading ? (
              <div className="flex flex-col gap-2 p-4">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-6 w-full" />
                ))}
              </div>
            ) : (
              <TraceWorkspace trace={activeTrace} observations={observations} />
            )}
            </div>
          )}
        </div>
      )}

      {activeSession ? (
        <div className="flex shrink-0 items-center gap-3 border-t border-border px-1 pt-2 text-[11px] text-muted-foreground">
          <span>
            会话 {activeSession.session_id.slice(0, 8)} · {activeSession.trace_count} 轮 ·{" "}
            {activeSession.observation_count} 步
          </span>
          {activeSession.total_usage ? <span>tokens {Math.round(activeSession.total_usage)}</span> : null}
          {activeSession.total_cost ? <span>cost ${activeSession.total_cost.toFixed(4)}</span> : null}
          {activeSession.workspace_root ? <span className="truncate">{activeSession.workspace_root}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 把一棵 trace 装配进 Langfuse 的 Provider 栈。
 *
 * 抽成单独组件是因为这些 Provider 必须在同一层里、且顺序固定；
 * 同时 IO 面板要读 SelectionContext，只能在 SelectionProvider 内部。
 */
function TraceWorkspace({
  trace,
  observations,
}: {
  trace: Trace;
  observations: Observation[];
}) {
  const [scores, setScores] = useState<WithStringifiedMetadata<ScoreDomain>[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await lfApi.scores.list({ traceId: trace.id, limit: 200 });
        if (cancelled) return;
        // 按 data_type 分别构造 ScoreDomain 的判别联合分支；
        // 未知类型返回 null 被过滤掉（不参与树的徽章展示）
        const mapped = rows
          .map((r) => toLangfuseScore(r, trace.workspace_root ?? "udash"))
          .filter((s): s is WithStringifiedMetadata<ScoreDomain> => s !== null);
        setScores(mapped);
      } catch {
        // 评分加载失败不影响执行树本身
        if (!cancelled) setScores([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [trace.id, trace.workspace_root]);

  const langfuseTrace: LangfuseTraceLike = useMemo(
    () => toLangfuseTrace(trace, observations),
    [trace, observations],
  );

  const langfuseObservations: ObservationReturnTypeWithMetadata[] = useMemo(
    () => observations.map((o) => toLangfuseObservation(o, trace)),
    [observations, trace],
  );

  return (
    // WindowHistoryAdapter：Langfuse 的选中节点 / 视图偏好写在 URL 查询参数上，
    // 需要一个 adapter 才能工作。这里用 DOM history（Electron 的 file:// 下可用），
    // 不需要路由库。副作用是这些偏好会反映到窗口 URL 上，对本地应用无影响。
    <QueryParamProvider adapter={WindowHistoryAdapter}>
      <ViewPreferencesProvider traceContext="fullscreen">
        {/* Provider 的顺序照上游 Trace.tsx 来，不是随手排的：
            - ScoreCacheProvider / CorrectionCacheProvider 提供评分与修正的共享缓存，
              tree / SpanContent / IOPreview 都会读，缺一个就抛
              "useXxxCache must be used within XxxCacheProvider"。
            - SelectionProvider 必须在 TraceDataProvider **之上**：上游用它让"当前选中项"
              反过来影响数据加载（选中项可能不在已加载的观测切片里，需要补拉）。
              放在下面会在某些路径上取不到最新选中态。 */}
        <ScoreCacheProvider>
          <CorrectionCacheProvider>
            <SelectionProvider>
              <TraceDataProvider
                trace={langfuseTrace}
                observations={langfuseObservations}
                serverScores={scores}
                corrections={[]}
                comments={new Map<string, number>()}
              >
                <SearchProvider>
                  <JsonExpansionProvider>
                    <WorkspaceBody
                      trace={trace}
                      observations={observations}
                      langfuseTrace={langfuseTrace}
                    />
                  </JsonExpansionProvider>
                </SearchProvider>
              </TraceDataProvider>
            </SelectionProvider>
          </CorrectionCacheProvider>
        </ScoreCacheProvider>
      </ViewPreferencesProvider>
    </QueryParamProvider>
  );
}

/** Provider 内部：左树右 IO */
function WorkspaceBody({
  trace,
  observations,
  langfuseTrace,
}: {
  trace: Trace;
  observations: Observation[];
  langfuseTrace: LangfuseTraceLike;
}) {
  const { selectedNodeId } = useSelection();

  const selected = useMemo(() => {
    if (!selectedNodeId) return null;
    if (selectedNodeId === traceNodeId(trace.id)) return null;
    return observations.find((o) => o.id === selectedNodeId) ?? null;
  }, [selectedNodeId, observations, trace.id]);

  // 未选中任何节点时展示 trace 级输入输出，选中观测时展示该观测的
  const ioInput = selected ? selected.input : trace.input;
  const ioOutput = selected ? selected.output : trace.output;
  const ioMetadata = selected ? selected.metadata : trace.metadata;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="w-[46%] min-w-[280px] shrink-0 overflow-auto border-r border-border">
        <TraceTree />
      </div>
      <div className="flex min-w-0 flex-1 flex-col overflow-auto">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <span className="truncate text-xs font-medium text-foreground">
            {selected ? (selected.name ?? selected.type) : (trace.name ?? "trace")}
          </span>
          {selected ? (
            <>
              <Badge>{selected.type}</Badge>
              {selected.level !== "DEFAULT" ? (
                <Badge tone={selected.level === "ERROR" ? "danger" : "warning"}>{selected.level}</Badge>
              ) : null}
              {selected.end_time ? (
                <span className="text-[11px] text-muted-foreground">
                  {formatDuration(selected.end_time - selected.start_time)}
                </span>
              ) : null}
              {selected.model ? (
                <span className="text-[11px] text-muted-foreground">{selected.model}</span>
              ) : null}
            </>
          ) : (
            <Badge>会话级</Badge>
          )}
        </div>

        {selected?.status_message ? (
          <p className="border-b border-border px-3 py-1.5 text-[11px] text-destructive">
            {selected.status_message}
          </p>
        ) : null}

        <div className="min-h-0 flex-1 p-3">
          <IOPreview
            input={ioInput ?? undefined}
            output={ioOutput ?? undefined}
            metadata={ioMetadata ?? undefined}
            observationName={selected?.name ?? undefined}
            observationType={selected?.type}
            observationId={selected?.id}
            projectId={langfuseTrace.projectId}
            traceId={trace.id}
            currentView="pretty"
          />
        </div>
      </div>
    </div>
  );
}
