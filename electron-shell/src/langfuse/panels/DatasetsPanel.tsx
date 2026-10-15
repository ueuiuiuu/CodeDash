/**
 * 数据集面板（需求 1）
 *
 * 左侧数据集列表，右侧该数据集的条目表格。
 * 条目的 input / expectedOutput / metadata 三列在 API 边界都是 JSON 字符串，
 * 面板里用 textarea 直接编辑 JSON 文本，保存前做一次合法性校验 —— 不合法就拦下来，
 * 而不是把坏数据写进库再让评测阶段去猜。
 *
 * CSV 导入的约定：表头用 `input,expected_output,metadata`（也接受 expectedOutput），
 * 三个单元格的内容都是 JSON。这与导出的格式对称，导出的文件可以直接改完再导回来。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { parseJson, type DatasetItem, type DatasetWithCount } from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import { parseCsv, parseCell, rowsToObjects, toCsv } from "../data/csv";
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

/** 表单里三个 JSON 字段的统一表示 */
type ItemDraft = {
  input: string;
  expectedOutput: string;
  metadata: string;
  status: string;
};

const EMPTY_DRAFT: ItemDraft = {
  input: "",
  expectedOutput: "",
  metadata: "",
  status: "ACTIVE",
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

  const selected = useMemo(
    () => datasets.find((d) => d.id === selectedId) ?? null,
    [datasets, selectedId],
  );

  const loadDatasets = useCallback(async (keepSelection = true) => {
    setLoading(true);
    setError(null);
    try {
      const list = await lfApi.datasets.list();
      setDatasets(list);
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
            input: target.input ?? "",
            expectedOutput: target.expected_output ?? "",
            metadata: target.metadata ?? "",
            status: target.status,
          }
        : EMPTY_DRAFT,
    );
    setDraftError(null);
    setItemModalOpen(true);
  };

  const saveItem = async () => {
    if (!selectedId) return;
    for (const [label, raw] of [
      ["输入", draft.input],
      ["期望输出", draft.expectedOutput],
      ["元数据", draft.metadata],
    ] as const) {
      const err = validateJsonField(raw);
      if (err) {
        setDraftError(`${label} 不是合法 JSON：${err}`);
        return;
      }
    }
    setDraftError(null);
    try {
      const payload = {
        input: draftToValue(draft.input),
        expectedOutput: draftToValue(draft.expectedOutput),
        metadata: draftToValue(draft.metadata),
        status: draft.status,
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

  // ---------- CSV 导入 / 导出 ----------

  /** 从当前数据集导出 CSV：列名与导入格式对称，改完可直接导回 */
  const exportCsv = async () => {
    if (!selected) return;
    const rows: Array<Array<string>> = [["input", "expected_output", "metadata", "status"]];
    for (const it of items) {
      rows.push([it.input ?? "", it.expected_output ?? "", it.metadata ?? "", it.status]);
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
    const parsed: Array<{ input?: unknown; expectedOutput?: unknown; metadata?: unknown }> = [];
    const bad: string[] = [];

    objects.forEach((obj, idx) => {
      // 兼容 expectedOutput / expected_output / 期望输出 三种写法
      const expectedRaw = obj.expected_output ?? obj.expectedOutput ?? obj["期望输出"] ?? "";
      const inputCell = parseCell(obj.input ?? "");
      const expectedCell = parseCell(expectedRaw);
      const metaCell = parseCell(obj.metadata ?? "");
      if (!inputCell.ok) bad.push(`第 ${idx + 2} 行 input 不是合法 JSON`);
      if (!expectedCell.ok) bad.push(`第 ${idx + 2} 行 expected_output 不是合法 JSON`);
      if (!metaCell.ok) bad.push(`第 ${idx + 2} 行 metadata 不是合法 JSON`);
      parsed.push({
        input: inputCell.value,
        expectedOutput: expectedCell.value,
        metadata: metaCell.value,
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

              {itemsLoading ? (
                <Spinner />
              ) : items.length === 0 ? (
                <EmptyState
                  title="该数据集还没有条目"
                  description="手工新建一条，或用 CSV 批量导入。CSV 表头为 input,expected_output,metadata，单元格内容是 JSON。"
                />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th className="w-10">#</Th>
                      <Th>输入 input</Th>
                      <Th>期望输出 expected_output</Th>
                      <Th className="w-24">状态</Th>
                      <Th className="w-40">创建时间</Th>
                      <Th className="w-24">操作</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => (
                      <Tr key={it.id}>
                        <Td className="text-foreground-tertiary">{idx + 1}</Td>
                        <Td>
                          <code className="text-[11px] text-foreground-secondary" title={it.input ?? ""}>
                            {previewValue(it.input)}
                          </code>
                        </Td>
                        <Td>
                          <code
                            className="text-[11px] text-foreground-secondary"
                            title={it.expected_output ?? ""}
                          >
                            {previewValue(it.expected_output)}
                          </code>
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
                    ))}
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
        title={editingItem ? "编辑评测项" : "新建评测项"}
        onClose={() => setItemModalOpen(false)}
        width={680}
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
        <Field
          label="输入 input"
          hint={'JSON。两点：空着表示不填；要存字符串必须带引号，例如 "hello"（不写引号会被当成非法 JSON 拦下）。'}
        >
          <Textarea
            value={draft.input}
            onChange={(e) => setDraft({ ...draft, input: e.target.value })}
            placeholder='{"question": "1+1=?"}'
          />
        </Field>
        <Field label="期望输出 expected_output" hint="JSON。评测器会把它作为参照，例如做精确匹配或给裁判模型看。">
          <Textarea
            value={draft.expectedOutput}
            onChange={(e) => setDraft({ ...draft, expectedOutput: e.target.value })}
            placeholder='{"answer": "2"}'
          />
        </Field>
        <Field label="元数据 metadata" hint="JSON。放标签、难度、来源等辅助信息，不参与判定。">
          <Textarea
            value={draft.metadata}
            onChange={(e) => setDraft({ ...draft, metadata: e.target.value })}
            placeholder='{"difficulty": "easy"}'
          />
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
          hint="表头需包含 input 与 expected_output（也接受 expectedOutput）；metadata 可选。三列的内容都按 JSON 解析。"
        >
          <Textarea
            className="min-h-[220px]"
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError(null);
            }}
            placeholder={'input,expected_output,metadata\n{"q":"1+1=?"},{"a":"2"},{"difficulty":"easy"}'}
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
