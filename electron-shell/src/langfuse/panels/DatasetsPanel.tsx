/**
 * 数据集面板（需求 1）
 *
 * 左侧数据集列表，右侧该数据集的条目表格。
 *
 * 条目就是**一次会话的输入**：会话可能有多轮输入（参考 UDash 的 Chain），
 * 所以输入在界面上是"一组文本"而不是一个 JSON 填空 —— 让用户手写 JSON 既别扭又容易写错，
 * 而绝大多数输入本来就是一句话。库里仍然存 JSON（`{"turns":[...]}`），
 * 由 `itemInputTurns` 统一解析，历史形态（裸字符串、任意 JSON）也都能读。
 *
 * CSV 导入的约定：表头用 `input,expected_output,metadata`（也接受 expectedOutput），
 * input / expected_output 允许直接写普通文本（不当 JSON 校验），metadata 仍然是 JSON。
 * 导出的格式与导入对称，改完可以直接导回来。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  COMPRESSION_MODE_HINT,
  COMPRESSION_MODE_LABEL,
  parseJson,
  type CompressionMode,
  type DatasetItem,
  type DatasetWithCount,
} from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import { parseCsv, parseCell, rowsToObjects, toCsv } from "../data/csv";
import { buildItemInput, itemInputTurns } from "../data/mappers";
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
  previewValue,
} from "../ui-kit";

/**
 * 条目表单。
 *
 * 一个条目就是"一次会话的输入"。会话可能有多轮输入（第一轮发完、Agent 答完再发第二轮，
 * 和 UDash 的 Chain 是一个意思），所以输入是**一组文本**而不是一个 JSON 填空 ——
 * 让用户手写 JSON 既别扭又容易写错，而绝大多数输入本来就是一句话。
 */
type ItemDraft = {
  /** 按轮次的输入文本；至少保留一项，空的会被忽略 */
  turns: string[];
  /** 期望输出（可选）。纯文本；评测器可以拿它当参照 */
  expectedOutput: string;
  /** 元数据（可选，JSON）。很少用，折叠在高级里 */
  metadata: string;
  status: string;
  /**
   * 记忆模式（同步 / 异步）。
   *
   * 这是**跑这条用例时**的上下文策略，不是数据本身的属性：
   *   异步 = 分层注入 + 后台压缩，压缩效果延迟一轮生效，不阻塞当前轮
   *   同步 = 全量原文 + 阻塞式全文压缩，越过阈值时本轮立即变短，延迟更高
   *
   * 短用例两种模式产出完全一样（都远没到 80% 的触发阈值），要测出差异得用长会话。
   */
  compressionMode: CompressionMode;
};

const EMPTY_DRAFT: ItemDraft = {
  turns: [""],
  expectedOutput: "",
  metadata: "",
  status: "ACTIVE",
  // 默认异步：与 agent-core 不带 compressionMode 时的行为一致，老用例升级后不会悄悄变慢
  compressionMode: "async",
};

/** 校验一个 JSON 文本框：空串合法（表示不填），非空则必须是合法 JSON */
function validateJsonField(raw: string): string | null {
  const s = raw.trim();
  if (s === "") return null;
  try {
    JSON.parse(s);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "JSON 不合法";
  }
}

/** 把表单里的 JSON 文本转成可入库的值；空串 → undefined（该列不写） */
function draftToValue(raw: string): unknown {
  const s = raw.trim();
  if (s === "") return undefined;
  return JSON.parse(s);
}

/**
 * 把库里存的 JSON 单元格还原成"给人看的纯文本"，用于回填表单。
 * 历史上可能存过 `"文本"` 也可能存过 `{"k":v}`，两种都要能显示、能继续编辑。
 */
function unwrapText(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  try {
    const v = JSON.parse(s);
    return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  } catch {
    return s;
  }
}

export default function DatasetsPanel() {
  const [datasets, setDatasets] = useState<DatasetWithCount[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [items, setItems] = useState<DatasetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 数据集表单
  const [datasetModalOpen, setDatasetModalOpen] = useState(false);
  const [editingDataset, setEditingDataset] = useState<DatasetWithCount | null>(null);
  const [datasetName, setDatasetName] = useState("");
  const [datasetDesc, setDatasetDesc] = useState("");

  // 条目表单
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DatasetItem | null>(null);
  const [draft, setDraft] = useState<ItemDraft>(EMPTY_DRAFT);
  const [draftError, setDraftError] = useState<string | null>(null);

  // CSV 导入
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  /**
   * 勾选的条目 id，用于批量设置记忆模式。
   *
   * 记忆模式是"跑之前"的配置，所以批量入口放在条目表格上而不是会话集上：
   * 先挑出一批长会话统一改成同步模式，再从数据集建会话集跑。
   */
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [modeBusy, setModeBusy] = useState(false);

  const selected = useMemo(
    () => datasets.find((d) => d.id === selectedId) ?? null,
    [datasets, selectedId],
  );

  /** 每个数据集被跑成了多少组会话集（"已跑 N 组"那一列） */
  const [setCounts, setSetCounts] = useState<Record<string, number>>({});

  const loadDatasets = useCallback(async (keepSelection = true) => {
    setLoading(true);
    setError(null);
    try {
      const [list, counts] = await Promise.all([
        lfApi.datasets.list(),
        lfApi.sessionSets.countsByDataset(),
      ]);
      setDatasets(list);
      setSetCounts(counts);
      setSelectedId((prev) => {
        if (keepSelection && prev && list.some((d) => d.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadItems = useCallback(async (datasetId: string | null) => {
    if (!datasetId) {
      setItems([]);
      return;
    }
    setItemsLoading(true);
    try {
      const list = await lfApi.datasetItems.list({ datasetId, limit: 500 });
      setItems(list);
      // 条目被删掉后勾选状态要跟着失效，否则批量操作会对着幽灵 id 发 UPDATE
      setCheckedIds((prev) => prev.filter((id) => list.some((it) => it.id === id)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setItemsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  useEffect(() => {
    void loadItems(selectedId);
  }, [selectedId, loadItems]);

  // ---------- 数据集 CRUD ----------

  const openDatasetModal = (target: DatasetWithCount | null) => {
    setEditingDataset(target);
    setDatasetName(target?.name ?? "");
    setDatasetDesc(target?.description ?? "");
    setDatasetModalOpen(true);
  };

  const saveDataset = async () => {
    const name = datasetName.trim();
    if (!name) {
      setError("数据集名称不能为空");
      return;
    }
    try {
      if (editingDataset) {
        await lfApi.datasets.update(editingDataset.id, {
          name,
          description: datasetDesc.trim() || null,
        });
      } else {
        const created = await lfApi.datasets.create({
          name,
          description: datasetDesc.trim() || null,
        });
        setSelectedId(created.id);
      }
      setDatasetModalOpen(false);
      setNotice("已保存");
      await loadDatasets();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteDataset = async (target: DatasetWithCount) => {
    if (!window.confirm(`删除数据集「${target.name}」？其条目会被移入「（已删除数据集）」占位集，不会丢失。`)) {
      return;
    }
    try {
      await lfApi.datasets.remove(target.id);
      await loadDatasets();
      setNotice("已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---------- 条目 CRUD ----------

  const openItemModal = (target: DatasetItem | null) => {
    setEditingItem(target);
    setDraft(
      target
        ? {
            // 老条目可能是字符串或任意 JSON，统一解析成轮次列表来编辑
            turns: (() => {
              const turns = itemInputTurns(target.input);
              return turns.length > 0 ? turns : [""];
            })(),
            // 期望输出可能是历史遗留的 JSON，原样显示成文本让用户自己决定改不改
            expectedOutput: unwrapText(target.expected_output),
            metadata: target.metadata ?? "",
            status: target.status,
            compressionMode: target.compression_mode ?? "async",
          }
        : EMPTY_DRAFT,
    );
    setDraftError(null);
    setItemModalOpen(true);
  };

  const saveItem = async () => {
    if (!selectedId) return;
    const turns = draft.turns.map((t) => t.trim()).filter(Boolean);
    if (turns.length === 0) {
      setDraftError("至少要写第一轮的输入");
      return;
    }
    for (const [label, raw] of [
      ["期望输出", draft.expectedOutput],
      ["元数据", draft.metadata],
    ] as const) {
      // 期望输出按纯文本存（不当 JSON 校验）；只有元数据仍然是 JSON
      if (label === "期望输出") continue;
      const err = validateJsonField(raw);
      if (err) {
        setDraftError(`${label} 不是合法 JSON：${err}`);
        return;
      }
    }
    setDraftError(null);
    try {
      const payload = {
        input: buildItemInput(turns),
        expectedOutput: draft.expectedOutput.trim() ? draft.expectedOutput.trim() : null,
        metadata: draftToValue(draft.metadata),
        status: draft.status,
        compressionMode: draft.compressionMode,
      };
      if (editingItem) {
        await lfApi.datasetItems.update(editingItem.id, payload);
      } else {
        await lfApi.datasetItems.create({ datasetId: selectedId, ...payload });
      }
      setItemModalOpen(false);
      await Promise.all([loadItems(selectedId), loadDatasets()]);
    } catch (e) {
      setDraftError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteItem = async (target: DatasetItem) => {
    if (!window.confirm("删除这条评测项？")) return;
    try {
      await lfApi.datasetItems.remove(target.id);
      await Promise.all([loadItems(selectedId), loadDatasets()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---------- 记忆模式（同步 / 异步） ----------

  /**
   * 给一批条目设置记忆模式。
   *
   * 单行下拉传一个 id，批量操作传勾选的全部 —— 两条路径共用同一个 IPC，
   * 因为落库都是同一条 UPDATE。改完重新拉一次列表而不做乐观更新：
   * 模式会影响后续跑批，显示值与库里的值不一致比多等一次往返更糟。
   */
  const setMode = async (ids: string[], mode: CompressionMode) => {
    if (ids.length === 0) return;
    setModeBusy(true);
    setError(null);
    try {
      const res = await lfApi.datasetItems.setCompressionMode(ids, mode);
      await Promise.all([loadItems(selectedId), loadDatasets()]);
      setNotice(`已把 ${res.updated} 条条目设为「${COMPRESSION_MODE_LABEL[mode]}」模式`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setModeBusy(false);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allChecked = items.length > 0 && checkedIds.length === items.length;

  const toggleAll = () => {
    setCheckedIds(allChecked ? [] : items.map((it) => it.id));
  };

  // ---------- CSV 导入 / 导出 ----------

  /** 从当前数据集导出 CSV：列名与导入格式对称，改完可直接导回 */
  const exportCsv = async () => {
    if (!selected) return;
    const rows: Array<Array<string>> = [
      ["input", "expected_output", "metadata", "status", "compression_mode"],
    ];
    for (const it of items) {
      rows.push([
        it.input ?? "",
        it.expected_output ?? "",
        it.metadata ?? "",
        it.status,
        it.compression_mode ?? "async",
      ]);
    }
    const csv = toCsv(rows);
    try {
      const safeName = selected.name.replace(/[\\/:*?"<>|]/g, "_");
      const res = await lfApi.writeExport(`${safeName}.csv`, csv, "datasets");
      setNotice(`已导出 ${items.length} 条到 ${res.path}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /** 选择文件并读取内容到导入框 */
  const pickImportFile = async () => {
    try {
      const picked = await lfApi.pickImportFile("选择数据集 CSV");
      if (!picked) return;
      setImportText(picked.content);
      setImportError(null);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  };

  /** 解析导入框内容并落库 */
  const runImport = async () => {
    if (!selectedId) return;
    const rows = parseCsv(importText, importText.includes("\t") && !importText.includes(",") ? "\t" : ",");
    if (rows.length < 2) {
      setImportError("至少需要表头行和一行数据");
      return;
    }
    const objects = rowsToObjects(rows);
    const parsed: Array<{
      input?: unknown;
      expectedOutput?: unknown;
      metadata?: unknown;
      compressionMode?: CompressionMode;
    }> = [];
    const bad: string[] = [];

    objects.forEach((obj, idx) => {
      // 兼容 expectedOutput / expected_output / 期望输出 三种写法
      const expectedRaw = obj.expected_output ?? obj.expectedOutput ?? obj["期望输出"] ?? "";
      const inputCell = parseCell(obj.input ?? "");
      const expectedCell = parseCell(expectedRaw);
      const metaCell = parseCell(obj.metadata ?? "");
      // 记忆模式也接受中英文两种写法；不写或写错就落回异步，不因为这一列把整批导入拦下来
      const modeRaw = String(
        obj.compression_mode ?? obj.compressionMode ?? obj["记忆模式"] ?? "",
      )
        .trim()
        .toLowerCase();
      const compressionMode: CompressionMode =
        modeRaw === "sync" || modeRaw === "同步" ? "sync" : "async";
      // input / expected_output 允许直接写一句话（不当 JSON 校验）——
      // 条目的输入本来就是「用户会说的话」，逼人写成 JSON 只会让人写错。
      // metadata 仍然是结构化字段，非法 JSON 会拦下来。
      if (!metaCell.ok) bad.push(`第 ${idx + 2} 行 metadata 不是合法 JSON`);
      const inputValue = inputCell.ok ? inputCell.value : (obj.input ?? "");
      const expectedValue = expectedCell.ok ? expectedCell.value : expectedRaw;
      parsed.push({
        input: inputValue,
        expectedOutput: expectedValue === "" ? undefined : expectedValue,
        metadata: metaCell.value,
        compressionMode,
      });
    });

    if (bad.length > 0) {
      setImportError(bad.slice(0, 5).join("；") + (bad.length > 5 ? ` …共 ${bad.length} 处` : ""));
      return;
    }

    try {
      await lfApi.datasetItems.createMany(selectedId, parsed);
      setImportOpen(false);
      setImportText("");
      setImportError(null);
      setNotice(`已导入 ${parsed.length} 条`);
      await Promise.all([loadItems(selectedId), loadDatasets()]);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---------- 渲染 ----------

  const importPreview = useMemo(() => {
    if (!importText.trim()) return null;
    const rows = parseCsv(importText, importText.includes("\t") && !importText.includes(",") ? "\t" : ",");
    return { dataRows: Math.max(0, rows.length - 1), header: rows[0] ?? [] };
  }, [importText]);

  return (
    <div className="flex flex-col">
      <PageHeader
        title="数据集"
        description="管理评测集与其条目。条目是「一次输入 + 期望输出」的样本，后续评测器会在它们上面跑分。"
        actions={
          <>
            <Button onClick={() => void loadDatasets()}>{/* i18n 未接入此处，保持简短 */}刷新</Button>
            <Button variant="primary" onClick={() => openDatasetModal(null)}>
              新建数据集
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void lfApi.root().then((r) => window.udash.openExplorer(r.exportDir));
            }}
          >
            打开导出目录
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      <div className="flex min-h-0 gap-4">
        {/* 左：数据集列表 */}
        <div className="flex w-64 shrink-0 flex-col gap-2">
          {loading ? (
            <Spinner />
          ) : datasets.length === 0 ? (
            <EmptyState
              title="还没有数据集"
              description="新建一个数据集，然后往里添加评测项，或用 CSV 批量导入。"
            />
          ) : (
            datasets.map((d) => (
              <Card
                key={d.id}
                className={cn(
                  "cursor-pointer p-3 transition-colors",
                  d.id === selectedId ? "border-primary-accent ring-1 ring-ring" : "hover:bg-accent/50",
                )}
              >
                <div onClick={() => setSelectedId(d.id)} className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground" title={d.name}>
                      {d.name}
                    </span>
                    <Badge>{d.item_count} 条</Badge>
                    {/* 数据集是"一批输入"，跑一次得一组会话集；同一批输入可以反复跑，
                        所以这里显式告诉用户"已经跑过几组"（同一批次的不同版本） */}
                    {setCounts[d.id] > 0 ? (
                      <Badge tone="info">已跑 {setCounts[d.id]} 组会话集</Badge>
                    ) : null}
                  </div>
                  {d.description ? (
                    <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{d.description}</p>
                  ) : null}
                  <p className="mt-1 text-[11px] text-foreground-tertiary">
                    更新于 {formatTime(d.updated_at)}
                  </p>
                </div>
                <div className="mt-2 flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDatasetModal(d);
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteDataset(d);
                    }}
                  >
                    删除
                  </Button>
                </div>
              </Card>
            ))
          )}
        </div>

        {/* 右：条目表格 */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {!selected ? (
            <EmptyState title="未选择数据集" description="从左侧选择一个数据集，或先新建一个。" />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">{selected.name}</span>
                <Badge>{items.length} 条</Badge>
                <div className="ml-auto flex items-center gap-1">
                  <Button size="sm" onClick={() => void exportCsv()} disabled={items.length === 0}>
                    导出 CSV
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setImportText("");
                      setImportError(null);
                      setImportOpen(true);
                    }}
                  >
                    导入 CSV
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => openItemModal(null)}>
                    新建条目
                  </Button>
                </div>
              </div>

              {/* 批量操作条：只在勾选了条目时出现，避免长期占位 */}
              {checkedIds.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                  <span className="text-xs text-foreground-secondary">
                    已选 {checkedIds.length} 条，批量设为
                  </span>
                  <Button size="sm" disabled={modeBusy} onClick={() => void setMode(checkedIds, "async")}>
                    异步
                  </Button>
                  <Button size="sm" disabled={modeBusy} onClick={() => void setMode(checkedIds, "sync")}>
                    同步
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCheckedIds([])}>
                    取消选择
                  </Button>
                  <span className="ml-auto text-[11px] text-muted-foreground">
                    模式决定这条用例怎么跑：同步在上下文越过阈值时会阻塞当前轮做全文压缩
                  </span>
                </div>
              ) : null}

              {itemsLoading ? (
                <Spinner />
              ) : items.length === 0 ? (
                <EmptyState
                  title="该数据集还没有条目"
                  description={
                    "手工新建一条（一条就是一次会话的输入，可以有多轮），或用 CSV 批量导入。" +
                    "CSV 表头为 input,expected_output,metadata；input 一列可以写一句话，也可以写 {\"turns\":[\"第一轮\",\"第二轮\"]}。"
                  }
                />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th className="w-8">
                        <input
                          type="checkbox"
                          checked={allChecked}
                          onChange={toggleAll}
                          title={allChecked ? "取消全选" : "全选"}
                          aria-label="全选"
                        />
                      </Th>
                      <Th className="w-10">#</Th>
                      <Th>输入（第一轮）</Th>
                      <Th className="w-20" align="right">
                        轮数
                      </Th>
                      <Th className="w-28">记忆模式</Th>
                      <Th>期望输出</Th>
                      <Th className="w-24">状态</Th>
                      <Th className="w-40">创建时间</Th>
                      <Th className="w-24">操作</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => {
                      const turns = itemInputTurns(it.input);
                      return (
                        <Tr key={it.id}>
                          <Td>
                            <input
                              type="checkbox"
                              checked={checkedIds.includes(it.id)}
                              onChange={() => toggleChecked(it.id)}
                              aria-label={`选择第 ${idx + 1} 条`}
                            />
                          </Td>
                          <Td className="text-foreground-tertiary">{idx + 1}</Td>
                          <Td>
                            <div className="line-clamp-2 text-[11px] text-foreground-secondary" title={turns.join("\n---\n")}>
                              {turns[0] ?? "（没有输入）"}
                            </div>
                          </Td>
                          <Td align="right" className="tabular-nums text-[11px] text-muted-foreground">
                            {turns.length}
                          </Td>
                          <Td>
                            {/* 就地改模式：跑会话集之前在这一列逐个/批量设定 */}
                            <Select
                              className="h-7 w-[96px] text-[11px]"
                              value={it.compression_mode ?? "async"}
                              title={COMPRESSION_MODE_HINT[it.compression_mode ?? "async"]}
                              disabled={modeBusy}
                              onChange={(e) =>
                                void setMode([it.id], e.target.value as CompressionMode)
                              }
                            >
                              <option value="async">异步</option>
                              <option value="sync">同步</option>
                            </Select>
                          </Td>
                          <Td>
                            <div className="line-clamp-2 text-[11px] text-muted-foreground" title={unwrapText(it.expected_output)}>
                              {unwrapText(it.expected_output) || "—"}
                            </div>
                          </Td>
                          <Td>
                            <Badge tone={it.status === "ACTIVE" ? "success" : "neutral"}>{it.status}</Badge>
                          </Td>
                          <Td className="text-[11px] text-muted-foreground">{formatTime(it.created_at)}</Td>
                          <Td>
                            <div className="flex gap-1">
                              <Button size="sm" variant="ghost" onClick={() => openItemModal(it)}>
                                编辑
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => void deleteItem(it)}>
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
            </>
          )}
        </div>
      </div>

      {/* 数据集表单 */}
      <Modal
        open={datasetModalOpen}
        title={editingDataset ? "编辑数据集" : "新建数据集"}
        onClose={() => setDatasetModalOpen(false)}
        footer={
          <>
            <Button onClick={() => setDatasetModalOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveDataset()}>
              保存
            </Button>
          </>
        }
      >
        <Field label="名称">
          <Input
            value={datasetName}
            onChange={(e) => setDatasetName(e.target.value)}
            placeholder="例如：代码生成回归集"
            autoFocus
          />
        </Field>
        <Field label="描述" hint="可选。写清楚这个数据集考察什么，将来回看时有用。">
          <Textarea value={datasetDesc} onChange={(e) => setDatasetDesc(e.target.value)} />
        </Field>
      </Modal>

      {/* 条目表单 */}
      <Modal
        open={itemModalOpen}
        title={editingItem ? "编辑条目" : "新建条目"}
        onClose={() => setItemModalOpen(false)}
        width={720}
        footer={
          <>
            <Button onClick={() => setItemModalOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveItem()}>
              保存
            </Button>
          </>
        }
      >
        {draftError ? <ErrorNote message={draftError} /> : null}

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-foreground-secondary">输入（按轮次）</span>
          <p className="text-[11px] text-muted-foreground">
            一个条目 = 一次会话的输入。会按顺序发给 Agent：第一轮发完、它答完，再发第二轮
            （和 UDash 的 Chain 一个意思）。只有一个问题就只写第一轮。
          </p>
          {draft.turns.map((t, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="mt-2 w-14 shrink-0 text-[11px] text-muted-foreground">第 {i + 1} 轮</span>
              <Textarea
                className="min-h-[64px]"
                value={t}
                placeholder={i === 0 ? "例如：阅读 src 目录，找出所有没有错误处理的 fetch 调用并修复" : ""}
                onChange={(e) => {
                  const next = [...draft.turns];
                  next[i] = e.target.value;
                  setDraft({ ...draft, turns: next });
                }}
              />
              {draft.turns.length > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1 shrink-0"
                  title="删掉这一轮"
                  onClick={() => setDraft({ ...draft, turns: draft.turns.filter((_, j) => j !== i) })}
                >
                  ✕
                </Button>
              ) : null}
            </div>
          ))}
          <div>
            <Button size="sm" onClick={() => setDraft({ ...draft, turns: [...draft.turns, ""] })}>
              ＋ 添加一轮输入
            </Button>
          </div>
        </div>

        <Field
          label="期望输出（可选）"
          hint="纯文本。只有「该答成什么样」有明确答案时才填，评测器可以拿它当参照；留空是正常的。"
        >
          <Textarea
            className="min-h-[64px]"
            value={draft.expectedOutput}
            onChange={(e) => setDraft({ ...draft, expectedOutput: e.target.value })}
            placeholder="留空表示这次会话没有标准答案"
          />
        </Field>

        <Field label="记忆模式" hint={COMPRESSION_MODE_HINT[draft.compressionMode]}>
          <Select
            value={draft.compressionMode}
            onChange={(e) =>
              setDraft({ ...draft, compressionMode: e.target.value as CompressionMode })
            }
          >
            <option value="async">异步（分层注入 + 后台压缩，不阻塞当前轮）</option>
            <option value="sync">同步（全量原文 + 阻塞式全文压缩，本轮立即生效）</option>
          </Select>
        </Field>

        <Field label="状态">
          <Select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            <option value="ACTIVE">ACTIVE（参与评测）</option>
            <option value="ARCHIVED">ARCHIVED（归档，不参与）</option>
          </Select>
        </Field>
      </Modal>

      {/* CSV 导入 */}
      <Modal
        open={importOpen}
        title="导入 CSV"
        onClose={() => setImportOpen(false)}
        width={720}
        footer={
          <>
            <Button onClick={() => setImportOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void runImport()} disabled={!importText.trim()}>
              导入{importPreview ? ` ${importPreview.dataRows} 条` : ""}
            </Button>
          </>
        }
      >
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void pickImportFile()}>
            选择文件…
          </Button>
          <span className="text-[11px] text-muted-foreground">
            或直接把 CSV / TSV 内容粘贴到下面的框里（支持从 Excel 复制）
          </span>
        </div>
        {importError ? <ErrorNote message={importError} /> : null}
        <Field
          label="CSV 内容"
          hint={
            '表头需包含 input 与 expected_output（也接受 expectedOutput）；metadata 可选。' +
            'input / expected_output 可以直接写普通文本；想一次写多轮输入，input 用 {"turns":["第一轮","第二轮"]}。'
          }
        >
          <Textarea
            className="min-h-[220px]"
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError(null);
            }}
            placeholder={'input,expected_output\n阅读 src 目录并修复没有错误处理的 fetch 调用,\n{"turns":["先读 README","再总结成三句话"]},'}
          />
        </Field>
        {importPreview ? (
          <p className="text-[11px] text-muted-foreground">
            识别到表头 [{importPreview.header.join(", ")}]，数据 {importPreview.dataRows} 行
          </p>
        ) : null}
      </Modal>
    </div>
  );
}
