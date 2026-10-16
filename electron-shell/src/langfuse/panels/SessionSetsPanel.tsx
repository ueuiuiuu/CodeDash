/**
 * 会话集面板
 *
 * 数据模型（这套说法在整个控制台里通用）：
 *   数据集 = 一批会话输入（有名字）；
 *   会话集 = 把某个数据集的输入**跑一遍的结果快照**，同一个数据集可以跑出多组；
 *   会话   = 集里的一个成员，就是一次对话，落库是一条 kind='SESSION' 的 runs。
 *
 * 所以这个面板的主路径是"选数据集 → 跑一批"，没有"未运行"状态：建集即运行。
 * 想再跑一次就再建一个集（改了提示词/换了模型之后各跑一次），旧集是历史快照。
 *
 * 面板分两级：列表 → 详情。这个面板只管"有哪些集、集里会话跑成什么样、怎么重跑失败的"。
 * **评测不在这里**：跑评测与看结论都在「评测结果」栏（详情里只给跳转与评测记录的名字）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  RUN_STATUS_LABEL,
  UNASSIGNED_SET_ID,
  parseJson,
  type AutoContinueOptions,
  type DatasetWithCount,
  type RunProgressEntry,
  type RunStatus,
  type SessionSetDetail,
  type SessionSetMember,
  type SessionSetWithCounts,
  type UdashSessionSummary,
} from "../../store/langfuse-types";
import { agent } from "../../store/agent";
import { rbacStore } from "../../store/rbac";
import { lfApi } from "../data/api";
import Transcript, { type RawTurn } from "./Transcript";
import {
  Badge,
  Button,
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
  source?: string;
  turns?: number;
};

/** 默认的集名：数据集名 + 时间。同一个数据集会跑多组，只写数据集名会撞成一堆同名 */
function defaultSetName(datasetName: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${datasetName} ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function SessionSetsPanel({
  workspaceRoot,
  onNavigate,
}: {
  workspaceRoot: string;
  onNavigate?: (section: "traces" | "scores", opts?: { sessionId?: string }) => void;
}) {
  const [sets, setSets] = useState<SessionSetWithCounts[]>([]);
  const [datasets, setDatasets] = useState<DatasetWithCount[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  /** 控制台当前激活的提示词槽位（用于在详情里说明"这组跑的时候用了哪些覆盖"） */
  const [consoleOverrideSlots, setConsoleOverrideSlots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** null = 列表页；否则是打开的集（可能是 UNASSIGNED_SET_ID） */
  const [openSetId, setOpenSetId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionSetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // 从数据集跑一组
  const [createOpen, setCreateOpen] = useState(false);
  const [newDatasetId, setNewDatasetId] = useState("");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newWorkspace, setNewWorkspace] = useState(workspaceRoot);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoMaxIterations, setAutoMaxIterations] = useState(3);
  const [autoTimeoutMin, setAutoTimeoutMin] = useState(20);
  const [autoCriteria, setAutoCriteria] = useState("");
  /** RBAC 角色（工具白名单）；空 = 全量工具，与主界面"不选角色"一致 */
  const [newRoleId, setNewRoleId] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);

  // 临时在集里加一个会话（与助手工具 langfuse_create_task 对应）
  const [caseOpen, setCaseOpen] = useState(false);
  const [newPrompt, setNewPrompt] = useState("");
  const [caseError, setCaseError] = useState<string | null>(null);
  const [caseBusy, setCaseBusy] = useState(false);

  // 导入 UDash 已有会话
  const [importOpen, setImportOpen] = useState(false);

  /** 右侧正在看的会话（左侧列表里选中哪一行） */
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  /** 会话的对话内容缓存：轮次 + 推进记录（按 runId 存，切来切去不用重取） */
  const [convCache, setConvCache] = useState<
    Record<string, { turns: RawTurn[]; progress: RunProgressEntry[] }>
  >({});
  const [convLoading, setConvLoading] = useState(false);
  const [rerunBusy, setRerunBusy] = useState(false);

  const loadSets = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const [list, datasetList, unassigned, consoleOverrides] = await Promise.all([
        lfApi.sessionSets.list(),
        lfApi.datasets.list(),
        lfApi.runs.countUnassigned(),
        lfApi.prompts.consoleOverrides(),
      ]);
      setSets(list);
      setDatasets(datasetList);
      setUnassignedCount(unassigned);
      setConsoleOverrideSlots(Object.keys(consoleOverrides));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string, opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setDetailLoading(true);
    try {
      setDetail(await lfApi.sessionSets.get(id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSets();
  }, [loadSets]);

  useEffect(() => {
    if (openSetId) void loadDetail(openSetId);
  }, [openSetId, loadDetail]);

  // 后台执行会持续推送状态：防抖后刷新当前视图
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const dispose = lfApi.runs.onChanged(() => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void loadSets({ silent: true });
        if (openSetId) void loadDetail(openSetId, { silent: true });
      }, 500);
    });
    return () => {
      dispose?.();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [loadSets, loadDetail, openSetId]);

  const isUnassigned = openSetId === UNASSIGNED_SET_ID;
  const openSet = openSetId && !isUnassigned ? sets.find((s) => s.id === openSetId) : null;
  /** 右侧正在看的那个会话 */
  const activeMember = detail?.members.find((m) => m.runId === activeRunId) ?? null;

  // ---------- 操作 ----------

  const createFromDataset = async () => {
    if (!newDatasetId) {
      setCreateError("先选一个数据集");
      return;
    }
    const name = newName.trim() || defaultSetName(datasets.find((d) => d.id === newDatasetId)?.name ?? "会话集");
    setCreateBusy(true);
    setCreateError(null);
    try {
      const autoContinue: AutoContinueOptions | null = autoEnabled
        ? {
            enabled: true,
            maxIterations: autoMaxIterations,
            timeoutMs: autoTimeoutMin * 60_000,
            judgeModel: null,
            criteria: autoCriteria.trim() || null,
          }
        : null;
      const res = await lfApi.sessionSets.createFromDataset({
        datasetId: newDatasetId,
        name,
        description: newDesc.trim() || null,
        workspaceRoot: newWorkspace.trim() || workspaceRoot,
        autoContinue,
        // 选角色 = 收窄工具面（和主界面底部那个角色选择是同一套 RBAC 数据）
        allowedTools: newRoleId ? (rbacStore.getRole(newRoleId)?.toolNames ?? null) : null,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      await loadSets({ silent: true });
      setOpenSetId(res.sessionSetId);
      setNotice(
        `已从数据集「${res.datasetName}」建出会话集「${res.sessionSetName}」，共 ${res.caseCount} 个会话；` +
          (res.queue.started
            ? `正在依次执行（${res.queue.processed} 个）`
            : `未开始执行：${res.queue.reason ?? "未知原因"}`) +
          (res.skipped.length > 0 ? `。有 ${res.skipped.length} 条条目因为输入为空被跳过` : ""),
      );
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreateBusy(false);
    }
  };

  const rerunFailed = async () => {
    if (!openSetId || isUnassigned) return;
    setRerunBusy(true);
    try {
      const res = await lfApi.sessionSets.rerunFailed({ sessionSetId: openSetId });
      setNotice(
        res.reset === 0
          ? "这个会话集里没有失败的会话"
          : res.started
            ? `已重新排入 ${res.reset} 个失败的会话，正在依次执行`
            : (res.reason ?? "未能启动"),
      );
      // 这些会话会被重新执行，缓存里的旧对话都不成立了
      if (res.reset > 0) setConvCache({});
      await loadDetail(openSetId, { silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRerunBusy(false);
    }
  };

  /** 再执行一个会话（同一个会话行重新跑一遍，不新建记录） */
  const rerunOne = async (m: SessionSetMember) => {
    try {
      const run = await lfApi.runs.get(m.runId);
      const cfg = parseJson<RunConfigShape | null>(run?.config_json ?? null, null);
      const res = await lfApi.runs.execute({
        runId: m.runId,
        autoContinue: cfg?.autoContinue ?? null,
        evaluateAfter: null,
      });
      if (!res.started) setError(res.reason ?? "会话未能启动");
      // 重新跑会往同一个会话里追加内容，缓存里的旧对话已经不成立了
      setConvCache((prev) => {
        const next = { ...prev };
        delete next[m.runId];
        return next;
      });
      if (openSetId) await loadDetail(openSetId, { silent: true });
      setActiveRunId(m.runId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /** 临时在集里加一个会话（不由数据集条目生成，因此没有期望输出） */
  const createCase = async () => {
    const prompt = newPrompt.trim();
    if (!prompt || !openSetId) {
      setCaseError("目标不能为空");
      return;
    }
    setCaseBusy(true);
    setCaseError(null);
    try {
      const autoContinue: AutoContinueOptions | null = autoEnabled
        ? {
            enabled: true,
            maxIterations: autoMaxIterations,
            timeoutMs: autoTimeoutMin * 60_000,
            judgeModel: null,
            criteria: autoCriteria.trim() || null,
          }
        : null;
      const created = await lfApi.runs.create({
        kind: "SESSION",
        sessionSetId: isUnassigned ? null : openSetId,
        workspaceRoot: newWorkspace.trim() || workspaceRoot,
        prompt,
        config: { autoContinue },
      });
      setCaseOpen(false);
      setNewPrompt("");
      const res = await lfApi.runs.execute({ runId: created.id, autoContinue, evaluateAfter: null });
      if (!res.started) setNotice(res.reason ?? "会话未能启动");
      await loadDetail(openSetId, { silent: true });
    } catch (e) {
      setCaseError(e instanceof Error ? e.message : String(e));
    } finally {
      setCaseBusy(false);
    }
  };

  /** 打开一个会话：左侧选中它，右侧拉它的对话与推进记录 */
  const openConversation = useCallback(
    async (m: SessionSetMember) => {
      setActiveRunId(m.runId);
      if (convCache[m.runId]) return;
      setConvLoading(true);
      try {
        const [run, history] = await Promise.all([
          lfApi.runs.get(m.runId),
          m.sessionId
            ? agent.getSessionHistory(m.sessionId)
            : Promise.resolve({ turns: [], history: [], ctxTokens: undefined }),
        ]);
        const progress =
          parseJson<RunConfigShape | null>(run?.config_json ?? null, null)?.progress ?? [];
        setConvCache((prev) => ({
          ...prev,
          [m.runId]: { turns: (history.turns ?? []) as RawTurn[], progress },
        }));
      } catch {
        setConvCache((prev) => ({ ...prev, [m.runId]: { turns: [], progress: [] } }));
      } finally {
        setConvLoading(false);
      }
    },
    [convCache],
  );

  /** 详情打开后默认选中第一个会话，右侧不至于空着 */
  useEffect(() => {
    if (!detail || activeRunId) return;
    const first = detail.members[0];
    if (first) void openConversation(first);
  }, [detail, activeRunId, openConversation]);

  const removeFromSet = async (m: SessionSetMember) => {
    if (!openSetId || isUnassigned) return;
    if (!window.confirm("把这个会话移出会话集？它不会被删除，会回到「未归类」。")) return;
    await lfApi.sessionSets.assign({ runIds: [m.runId], sessionSetId: null });
    await loadDetail(openSetId, { silent: true });
    await loadSets({ silent: true });
  };

  const deleteCase = async (m: SessionSetMember) => {
    if (!window.confirm("删除这条会话记录？它产生的对话、追踪数据与已有评分都不受影响。")) return;
    await lfApi.runs.remove(m.runId);
    if (openSetId) await loadDetail(openSetId, { silent: true });
    await loadSets({ silent: true });
  };

  const exportConversation = async (m: SessionSetMember) => {
    if (!m.sessionId) {
      setError("这个会话还没执行过，没有对话可导出");
      return;
    }
    try {
      const { history } = await agent.getSessionHistory(m.sessionId);
      const lines = [
        `# 会话导出`,
        ``,
        `- 会话集：${detail?.set.name ?? (isUnassigned ? "未归类" : openSetId)}`,
        `- 来源数据集：${detail?.set.dataset_id ? (openSet?.dataset_name ?? detail.set.dataset_id) : "（不是由数据集生成）"}`,
        `- 会话 runId：\`${m.runId}\``,
        `- UDash 会话 ID：\`${m.sessionId}\``,
        `- 工作区：\`${m.workspaceRoot ?? "(未设置)"}\``,
        `- 状态：${RUN_STATUS_LABEL[m.status]}`,
        `- 创建时间：${formatTime(m.createdAt)}`,
        ``,
        `## 完整对话记录`,
        ``,
      ];
      for (const item of Array.isArray(history) ? history : []) {
        const msg = item as { role?: string; content?: unknown };
        if (msg.role !== "user" && msg.role !== "assistant") continue;
        const text = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
        lines.push(`**${msg.role}**`, ``, text, ``);
      }
      const progress = convCache[m.runId]?.progress ?? [];
      if (progress.length > 0) {
        lines.push(`## 执行过程（自动推进）`, ``);
        for (const p of progress) {
          if (p.turn) {
            lines.push(`### 第 ${p.turn} 轮`, ``);
            if (p.message) lines.push("```", p.message, "```", ``);
            if (p.output) lines.push(p.output, ``);
          }
          if (p.judge) {
            lines.push(`裁判：${p.judge.done ? "已达成" : "继续"}${p.judge.reason ? ` —— ${p.judge.reason}` : ""}`, ``);
          }
        }
      }
      const res = await lfApi.writeExport(
        `session-${m.runId.slice(0, 8)}.md`,
        lines.join("\n"),
        "conversations",
      );
      setNotice(`已导出：${res.path}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteSet = async (s: SessionSetWithCounts) => {
    if (
      !window.confirm(
        `删除会话集「${s.name}」？集里的 ${s.member_count} 个会话不会被删除，它们会回到「未归类」。`,
      )
    ) {
      return;
    }
    try {
      await lfApi.sessionSets.remove(s.id);
      if (openSetId === s.id) setOpenSetId(null);
      await loadSets({ silent: true });
      setNotice("会话集已删除，其中的会话已回到「未归类」");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 切会话集时清掉右侧状态，免得停在上一个集的会话上
  useEffect(() => {
    setActiveRunId(null);
    setConvCache({});
  }, [openSetId]);

  const stats = useMemo(() => {
    const members = detail?.members ?? [];
    const counts: Record<string, number> = {};
    for (const m of members) counts[m.status] = (counts[m.status] ?? 0) + 1;
    return {
      total: members.length,
      failed: counts.FAILED ?? 0,
      running: counts.RUNNING ?? 0,
      counts,
    };
  }, [detail]);

  // ---------- 列表页 ----------

  if (!openSetId) {
    return (
      <>
        <PageHeader
          title="会话集"
          description="会话集 = 把某个数据集的输入跑一遍的结果快照（一个数据集可以跑出多组）。每个会话是一次真实对话；点进去能看它每一轮的过程，也能重跑失败的。评测入口在「评测结果」栏。"
          actions={
            <>
              <Button onClick={() => void loadSets()}>刷新</Button>
              <Button
                onClick={() => {
                  setImportOpen(true);
                }}
              >
                导入已有会话
              </Button>
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                从数据集跑一组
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

        {loading ? (
          <Spinner />
        ) : sets.length === 0 && unassignedCount === 0 ? (
          <EmptyState
            title="还没有会话集"
            description="先到「数据集」里准备一批输入，然后回到这里点「从数据集跑一组」；也可以「导入已有会话」把 UDash 里已经发生过的对话收进来。"
            action={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                从数据集跑一组
              </Button>
            }
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>会话集</Th>
                <Th className="w-44">来自数据集</Th>
                <Th className="w-20" align="right">
                  会话数
                </Th>
                <Th className="w-52">结果</Th>
                <Th className="w-20" align="right">
                  评测
                </Th>
                <Th className="w-32">创建时间</Th>
                <Th className="w-32">操作</Th>
              </tr>
            </thead>
            <tbody>
              {sets.map((s) => (
                <Tr key={s.id} onClick={() => setOpenSetId(s.id)}>
                  <Td>
                    <div className="font-medium text-foreground">{s.name}</div>
                    {s.description ? (
                      <div className="truncate text-[11px] text-muted-foreground">{s.description}</div>
                    ) : null}
                  </Td>
                  <Td className="text-[11px] text-muted-foreground">
                    {s.dataset_name ?? "（导入的会话）"}
                  </Td>
                  <Td align="right" className="tabular-nums">
                    {s.member_count}
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {s.completed_count > 0 ? (
                        <Badge tone="success">成功 {s.completed_count}</Badge>
                      ) : null}
                      {s.failed_count > 0 ? <Badge tone="danger">失败 {s.failed_count}</Badge> : null}
                      {s.running_count > 0 ? <Badge tone="info">进行 {s.running_count}</Badge> : null}
                      {s.member_count === 0 ? (
                        <span className="text-[11px] text-muted-foreground">空集</span>
                      ) : null}
                    </div>
                  </Td>
                  <Td align="right" className="tabular-nums text-[11px] text-muted-foreground">
                    {s.evaluation_count > 0 ? `${s.evaluation_count} 次` : "—"}
                  </Td>
                  <Td className="text-[11px] text-muted-foreground">{formatTime(s.created_at)}</Td>
                  <Td>
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => setOpenSetId(s.id)}>
                        打开
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void deleteSet(s)}>
                        删除
                      </Button>
                    </div>
                  </Td>
                </Tr>
              ))}
              {unassignedCount > 0 ? (
                <Tr onClick={() => setOpenSetId(UNASSIGNED_SET_ID)}>
                  <Td>
                    <div className="font-medium text-foreground">未归类</div>
                    <div className="text-[11px] text-muted-foreground">
                      会话集上线之前跑出来的执行。打开后可以把它们归入某个集。
                    </div>
                  </Td>
                  <Td className="text-[11px] text-muted-foreground">—</Td>
                  <Td align="right" className="tabular-nums">
                    {unassignedCount}
                  </Td>
                  <Td>
                    <Badge tone="warning">待归类</Badge>
                  </Td>
                  <Td className="text-right text-[11px] text-muted-foreground">—</Td>
                  <Td className="text-[11px] text-muted-foreground">—</Td>
                  <Td>
                    <Button size="sm" onClick={() => setOpenSetId(UNASSIGNED_SET_ID)}>
                      打开
                    </Button>
                  </Td>
                </Tr>
              ) : null}
            </tbody>
          </Table>
        )}

        <ImportSessionsModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          sets={sets}
          onDone={async (setId, message) => {
            setImportOpen(false);
            setNotice(message);
            await loadSets({ silent: true });
            if (setId) setOpenSetId(setId);
          }}
        />

        {/* 从数据集跑一组 */}
        <Modal
          open={createOpen}
          title="从数据集跑一组会话集"
          onClose={() => setCreateOpen(false)}
          width={720}
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button variant="primary" disabled={createBusy} onClick={() => void createFromDataset()}>
                {createBusy ? "创建中…" : "创建并开始跑"}
              </Button>
            </>
          }
        >
          {createError ? <ErrorNote message={createError} /> : null}
          <p className="text-[11px] text-muted-foreground">
            数据集里每条条目的 input 会变成一个会话，创建后立刻依次执行。
            同一个数据集可以跑多组（比如改了提示词之后再跑一次），所以集名默认带了时间，也可以自己改。
          </p>
          <Field label="数据集" hint="用它的条目输入当每个会话的目标">
            <Select
              value={newDatasetId}
              onChange={(e) => {
                setNewDatasetId(e.target.value);
                const ds = datasets.find((d) => d.id === e.target.value);
                if (ds) setNewName(defaultSetName(ds.name));
              }}
            >
              <option value="">请选择</option>
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}（{d.item_count} 条）
                </option>
              ))}
            </Select>
          </Field>
          {datasets.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              还没有数据集。先到「数据集」页建一个并加几条条目（input 就是会话要执行的目标）。
            </p>
          ) : null}
          <Field label="会话集名称" hint="允许重名；列表里还会显示来源数据集与创建时间">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} />
          </Field>
          <Field label="说明" hint="可选">
            <Textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
          </Field>
          <Field label="目标工作区" hint="Agent 在这个目录里干活；整集共用。默认是 Langfuse 项目目录">
            <Input value={newWorkspace} onChange={(e) => setNewWorkspace(e.target.value)} />
          </Field>

          <Field
            label="工具权限（RBAC 角色）"
            hint="和主界面底部的角色选择是同一套。默认不限 = 全量工具；选「只读」这类角色可以限制它动手的范围"
          >
            <Select value={newRoleId} onChange={(e) => setNewRoleId(e.target.value)}>
              <option value="">不限（全量工具）</option>
              {rbacStore.getRoles().map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}（{r.toolNames.length} 个工具）
                </option>
              ))}
            </Select>
          </Field>

          <p className="text-[11px] text-muted-foreground">
            这次跑用的是 UDash 那套 Agent：同一份模型与权限设置、同一套工具与系统提示词。
            如果「提示词管理」里激活了版本，控制台跑的会话会用那一版（不影响主界面）。
          </p>
          <div className="flex flex-col gap-3 rounded-md border border-border p-3">
            <div className="flex items-center gap-2">
              <input
                id="ss-auto"
                type="checkbox"
                checked={autoEnabled}
                onChange={(e) => setAutoEnabled(e.target.checked)}
              />
              <label htmlFor="ss-auto" className="text-xs font-medium text-foreground-secondary">
                自动推进（每轮结束后由裁判模型决定是否继续，并写下一步指令）
              </label>
            </div>
            {autoEnabled ? (
              <div className="grid grid-cols-2 gap-3">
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
                <div className="col-span-2">
                  <Field label="额外完成标准" hint="写给裁判看，例如「必须列出所有改动文件」">
                    <Textarea
                      className="min-h-[60px]"
                      value={autoCriteria}
                      onChange={(e) => setAutoCriteria(e.target.value)}
                    />
                  </Field>
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                关闭后每个会话只跑一轮：发一次目标、拿一次产出就结束。
              </p>
            )}
          </div>
        </Modal>
      </>
    );
  }

  // ---------- 详情页 ----------

  return (
    <>
      <PageHeader
        title={detail?.set.name ?? (isUnassigned ? "未归类" : "会话集")}
        description={
          detail?.set.description ??
          (isUnassigned
            ? "会话集上线之前跑出来的执行。选中它们可以归入某个会话集。"
            : `来自数据集：${openSet?.dataset_name ?? "（未知）"}。点会话行可以展开看它每一轮的过程。`)
        }
        actions={
          <>
            <Button onClick={() => setOpenSetId(null)}>← 返回列表</Button>
            <Button onClick={() => void loadDetail(openSetId, { silent: true })}>刷新</Button>
            {onNavigate ? <Button onClick={() => onNavigate("scores")}>去评测结果</Button> : null}
            {stats.failed > 0 ? (
              <Button
                variant="primary"
                disabled={rerunBusy || stats.running > 0}
                onClick={() => void rerunFailed()}
              >
                {stats.running > 0 ? "有会话在执行" : rerunBusy ? "启动中…" : `重跑失败的 ${stats.failed} 个`}
              </Button>
            ) : null}
            {!isUnassigned ? <Button onClick={() => setImportOpen(true)}>导入会话</Button> : null}
            <Button onClick={() => setCaseOpen(true)}>临时加一个会话</Button>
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

      {detailLoading && !detail ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>共 {stats.total} 个会话</span>
            {(["PENDING", "RUNNING", "COMPLETED", "FAILED"] as RunStatus[]).map((s) =>
              stats.counts[s] ? (
                <span key={s} className="flex items-center gap-1">
                  <Badge tone={STATUS_TONE[s]}>{RUN_STATUS_LABEL[s]}</Badge>
                  {stats.counts[s]}
                </span>
              ) : null,
            )}
            {openSet?.dataset_name ? <span>来源数据集：{openSet.dataset_name}</span> : null}
            {/* "接上 UDash 渠道"的透明度：这次跑限制了什么工具、提示词有没有被覆盖 */}
            <span>
              工具权限：
              {(() => {
                const n = (parseJson<{ allowedTools?: string[] } | null>(
                  detail?.set.config_json ?? null,
                  null,
                )?.allowedTools ?? []).length;
                return n > 0 ? `限 ${n} 个工具（角色）` : "不限";
              })()}
            </span>
            <span>
              提示词：
              {consoleOverrideSlots.length > 0
                ? `控制台激活了 ${consoleOverrideSlots.length} 个槽位`
                : "跟随 UDash / 默认"}
            </span>
          </div>

          {/* 左：会话列表（标题 + 操作）；右：选中会话的对话（只读，没有输入框） */}
          <div className="flex h-[min(72vh,860px)] min-h-0 gap-4">
            <div className="flex w-80 shrink-0 flex-col gap-1.5 overflow-auto pr-1">
              {(detail?.members ?? []).map((m) => {
                const active = activeRunId === m.runId;
                return (
                  <div
                    key={m.runId}
                    role="button"
                    tabIndex={0}
                    onClick={() => void openConversation(m)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") void openConversation(m);
                    }}
                    className={cn(
                      "flex cursor-pointer flex-col gap-1 rounded-md border px-2.5 py-2",
                      active
                        ? "border-primary-accent bg-accent/40"
                        : "border-border hover:bg-accent/30",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <Badge tone={STATUS_TONE[m.status]}>{RUN_STATUS_LABEL[m.status]}</Badge>
                      <span className="truncate text-xs font-medium text-foreground" title={m.prompt ?? ""}>
                        {m.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                      <span>{m.source === "IMPORTED" ? "导入的会话" : "跑出来的会话"}</span>
                      <span>{m.turns || 0} 轮</span>
                      {m.durationMs ? <span>{formatDuration(m.durationMs)}</span> : null}
                      {m.scoreCount > 0 ? <span>已评 {m.scoreCount} 条</span> : null}
                    </div>
                    {m.error ? (
                      <div className="truncate text-[10px] text-destructive" title={m.error}>
                        {m.error.slice(0, 90)}
                      </div>
                    ) : null}
                    {/* 操作按钮：点它们不该切换右侧显示的会话 */}
                    <div
                      className="flex flex-wrap gap-1 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      {m.source === "EXECUTED" ? (
                        <Button
                          size="sm"
                          variant={m.status === "FAILED" ? "primary" : "secondary"}
                          disabled={m.status === "RUNNING"}
                          onClick={() => void rerunOne(m)}
                        >
                          {m.status === "RUNNING"
                            ? "执行中"
                            : m.status === "FAILED"
                              ? "重新运行"
                              : "再执行"}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        disabled={!m.sessionId}
                        onClick={() => onNavigate?.("traces", { sessionId: m.sessionId ?? undefined })}
                      >
                        追踪
                      </Button>
                      <Button size="sm" disabled={!m.sessionId} onClick={() => void exportConversation(m)}>
                        导出
                      </Button>
                      {!isUnassigned ? (
                        <Button size="sm" variant="ghost" onClick={() => void removeFromSet(m)}>
                          移出
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => void deleteCase(m)}>
                        删除
                      </Button>
                    </div>
                  </div>
                );
              })}

              {(detail?.members.length ?? 0) === 0 ? (
                <EmptyState
                  title="这个集还是空的"
                  description="从数据集跑一组新的，或者把 UDash 里已有的会话导入进来。"
                  action={
                    <div className="flex gap-2">
                      {!isUnassigned ? (
                        <Button onClick={() => setImportOpen(true)}>导入会话</Button>
                      ) : null}
                      <Button variant="primary" onClick={() => setOpenSetId(null)}>
                        去列表建一个
                      </Button>
                    </div>
                  }
                />
              ) : null}
            </div>

            {/* 对话：和助手一样的呈现（用户气泡 / Agent 回复 / 工具调用 / 裁判判定），
                但没有输入框 —— 这里看的是已经跑完的一次会话 */}
            <div className="flex min-w-0 flex-1 flex-col rounded-lg border border-border">
              {activeMember ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                    <span className="truncate text-xs font-bold text-foreground" title={activeMember.prompt ?? ""}>
                      {activeMember.label}
                    </span>
                    <Badge tone={STATUS_TONE[activeMember.status]}>
                      {RUN_STATUS_LABEL[activeMember.status]}
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">
                      {activeMember.turns || 0} 轮
                      {activeMember.durationMs ? ` · ${formatDuration(activeMember.durationMs)}` : ""}
                    </span>
                    {activeMember.sessionId ? (
                      <Button
                        size="sm"
                        className="ml-auto"
                        onClick={() =>
                          onNavigate?.("traces", { sessionId: activeMember.sessionId ?? undefined })
                        }
                      >
                        在追踪中看每一步的原始输入输出
                      </Button>
                    ) : null}
                  </div>
                  <div className="udash-chat-host min-h-0 flex-1 overflow-auto px-4 py-4">
                    {convLoading && !convCache[activeMember.runId] ? (
                      <Spinner label="读取对话…" />
                    ) : (
                      <Transcript
                        turns={convCache[activeMember.runId]?.turns ?? []}
                        progress={convCache[activeMember.runId]?.progress ?? []}
                      />
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center px-6 text-xs text-muted-foreground">
                  从左边选一个会话，这里会显示它的完整对话过程。
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 临时加一个会话 */}
      <Modal
        open={caseOpen}
        title="临时加一个会话"
        onClose={() => setCaseOpen(false)}
        width={720}
        footer={
          <>
            <Button onClick={() => setCaseOpen(false)}>取消</Button>
            <Button variant="primary" disabled={caseBusy} onClick={() => void createCase()}>
              {caseBusy ? "创建中…" : "创建并执行"}
            </Button>
          </>
        }
      >
        {caseError ? <ErrorNote message={caseError} /> : null}
        <p className="text-[11px] text-muted-foreground">
          手工指定的目标，不会关联数据集条目（因此评测时没有"期望输出"可用）。
          要成批跑有标准答案的输入，用列表页的「从数据集跑一组」。
        </p>
        <Field label="目标" hint="作为第一条用户消息发给 Agent">
          <Textarea
            className="min-h-[110px]"
            value={newPrompt}
            onChange={(e) => setNewPrompt(e.target.value)}
          />
        </Field>
        <Field label="目标工作区">
          <Input value={newWorkspace} onChange={(e) => setNewWorkspace(e.target.value)} />
        </Field>
      </Modal>

      <ImportSessionsModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        sets={sets}
        defaultSetId={isUnassigned ? null : openSetId}
        onDone={async (setId, message) => {
          setImportOpen(false);
          setNotice(message);
          await loadSets({ silent: true });
          if (setId) {
            setOpenSetId(setId);
            await loadDetail(setId, { silent: true });
          } else if (openSetId) {
            await loadDetail(openSetId, { silent: true });
          }
        }}
      />
    </>
  );
}

// ============================================================
// 导入会话
// ============================================================

/**
 * 导入模态。
 *
 * 按项目分组列出 UDash 会话（可能来自不同项目，这正是需求要的），
 * 选导入到哪个集（已有 / 新建）。已经在某个集里的会话会标出来并禁用勾选 ——
 * 否则用户很容易连点两下导出一堆重复成员。
 */
function ImportSessionsModal({
  open,
  onClose,
  sets,
  defaultSetId,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  sets: SessionSetWithCounts[];
  defaultSetId?: string | null;
  onDone: (setId: string | null, message: string) => void | Promise<void>;
}) {
  const [sessions, setSessions] = useState<UdashSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<string>(defaultSetId ?? "");
  const [newSetName, setNewSetName] = useState("");
  const [busy, setBusy] = useState(false);
  const [skippedNotice, setSkippedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTarget(defaultSetId ?? "");
    setSelected(new Set());
    setError(null);
    setSkippedNotice(null);
    setLoading(true);
    lfApi.udashSessions
      .list()
      .then(setSessions)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [open, defaultSetId]);

  /** 按项目分组；同一项目里的会话按时间倒序 */
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = sessions.filter((s) => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        String(s.workspaceRoot ?? "").toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q)
      );
    });
    const map = new Map<string, UdashSessionSummary[]>();
    for (const s of filtered) {
      const key = s.workspaceRoot ?? "（没有项目路径）";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [sessions, query]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const doImport = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) {
      setError("先勾选要导入的会话");
      return;
    }
    if (!target && !newSetName.trim()) {
      setError("选择导入到哪个会话集，或给新集起个名字");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const byId = new Map(sessions.map((s) => [s.sessionId, s]));
      const res = await lfApi.importSessions({
        sessionSetId: target || null,
        name: target ? null : newSetName.trim(),
        sessions: ids.map((id) => ({
          sessionId: id,
          workspaceRoot: byId.get(id)?.workspaceRoot ?? null,
        })),
      });
      const msg =
        `已导入 ${res.imported.length} 个会话到「${res.sessionSetName ?? ""}」` +
        (res.skipped.length > 0 ? `，跳过 ${res.skipped.length} 个` : "") +
        (res.imported.length > 0
          ? `（重建了 ${res.imported.reduce((n, r) => n + r.turns, 0)} 轮追踪数据）`
          : "");
      if (res.skipped.length > 0 && res.imported.length === 0) {
        // 全被跳过时留在窗口里说明原因，避免"点了没反应"
        setSkippedNotice(res.skipped.map((s) => `${s.sessionId.slice(0, 8)}：${s.reason}`).join("；"));
        return;
      }
      await onDone(res.sessionSetId, msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="导入 UDash 会话"
      onClose={onClose}
      width={900}
      footer={
        <>
          <span className="mr-auto text-[11px] text-muted-foreground">已选 {selected.size} 个</span>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={busy} onClick={() => void doImport()}>
            {busy ? "导入中…" : "导入"}
          </Button>
        </>
      }
    >
      {error ? <ErrorNote message={error} /> : null}
      {skippedNotice ? (
        <div className="rounded-md border border-border bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
          没有导入任何会话：{skippedNotice}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Field label="导入到" hint="已有会话集">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">（新建一个会话集）</option>
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.member_count} 个会话）
              </option>
            ))}
          </Select>
        </Field>
        <Field label="新集名称" hint="只在上面选了「新建」时用">
          <Input
            value={newSetName}
            disabled={!!target}
            placeholder="如：导入的历史对话"
            onChange={(e) => setNewSetName(e.target.value)}
          />
        </Field>
      </div>

      <Field label="搜索" hint="按标题、项目路径或会话 id 过滤">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入关键词" />
      </Field>

      {loading ? (
        <Spinner label="读取 UDash 会话…" />
      ) : grouped.length === 0 ? (
        <p className="text-xs text-muted-foreground">没有匹配的会话。</p>
      ) : (
        <div className="max-h-[46vh] overflow-auto rounded-md border border-border">
          {grouped.map(([project, list]) => (
            <div key={project}>
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-muted px-2.5 py-1.5">
                <span className="truncate text-[11px] font-medium text-foreground-secondary" title={project}>
                  {project}
                </span>
                <span className="text-[10px] text-muted-foreground">{list.length} 个会话</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      const importable = list.filter((s) => !s.sessionSetId);
                      const allSelected = importable.every((s) => next.has(s.sessionId));
                      for (const s of importable) {
                        if (allSelected) next.delete(s.sessionId);
                        else next.add(s.sessionId);
                      }
                      return next;
                    })
                  }
                >
                  全选/取消
                </Button>
              </div>
              {list.map((s) => {
                const already = !!s.sessionSetId;
                const checked = selected.has(s.sessionId);
                return (
                  <label
                    key={s.sessionId}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 border-b border-border/60 px-2.5 py-1.5 text-xs",
                      checked ? "bg-accent/40" : "hover:bg-accent/20",
                      already && "opacity-60",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(s.sessionId)}
                      disabled={already}
                    />
                    <span className="min-w-0 flex-1 truncate" title={s.title}>
                      {s.title}
                    </span>
                    {already ? (
                      <Badge tone="info">已在「{s.sessionSetName}」</Badge>
                    ) : s.turnCount === 0 ? (
                      <Badge tone="warning">空会话</Badge>
                    ) : (
                      <span className="shrink-0 text-[10px] text-muted-foreground">{s.turnCount} 轮</span>
                    )}
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {formatTime(s.createdAt)}
                    </span>
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
