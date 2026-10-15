/**
 * 评测器面板（需求 2：规则匹配型 + LLM 型两类评测规则）
 *
 * 结构：左侧评测器列表，右侧「定义 + 试跑 + 版本历史」。
 *
 * 两个设计取舍：
 *
 * 1. **类型创建后不可改**。上游把 type 挂在评测器本体上（不在版本上），
 *    改类型会让历史版本失去意义（规则型版本的 rule_config 对 LLM 型没有含义）。
 *    需要换类型就新建一个评测器。
 *
 * 2. **保存即产生新版本**，不原地覆盖。这样"改了提示词后分数变差"可以回看是哪次改的，
 *    也符合执行时"总取最新版本"的语义。历史版本只读展示。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  parseJson,
  type EvalPreviewResult,
  type EvaluatorRuleOp,
  type EvaluatorType,
  type EvaluatorWithLatest,
  type EvaluatorVersion,
  type OutputDefinition,
  type PromptMessage,
  type RuleConfig,
  type ScoreDataType,
  type VariableMapping,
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

// ============================================================
// 常量与辅助
// ============================================================

const RULE_OPS: Array<{ value: EvaluatorRuleOp; label: string; needsPattern: boolean; needsThreshold: boolean; needsSchema: boolean }> = [
  { value: "contains", label: "包含指定文本", needsPattern: true, needsThreshold: false, needsSchema: false },
  { value: "not_contains", label: "不包含指定文本", needsPattern: true, needsThreshold: false, needsSchema: false },
  { value: "regex", label: "匹配正则", needsPattern: true, needsThreshold: false, needsSchema: false },
  { value: "not_regex", label: "不匹配正则", needsPattern: true, needsThreshold: false, needsSchema: false },
  { value: "equals", label: "等于（JSON 按结构比较）", needsPattern: true, needsThreshold: false, needsSchema: false },
  { value: "json_schema", label: "符合 JSON Schema", needsPattern: false, needsThreshold: false, needsSchema: true },
  { value: "is_json", label: "是合法 JSON", needsPattern: false, needsThreshold: false, needsSchema: false },
  { value: "length_lt", label: "长度小于阈值", needsPattern: false, needsThreshold: true, needsSchema: false },
  { value: "length_gt", label: "长度大于阈值", needsPattern: false, needsThreshold: true, needsSchema: false },
];

const RULE_FIELDS: Array<{ value: RuleConfig["field"]; label: string }> = [
  { value: "output", label: "输出 output" },
  { value: "input", label: "输入 input" },
  { value: "metadata", label: "元数据 metadata" },
  { value: "toolCalls", label: "工具调用 toolCalls" },
  { value: "name", label: "名称 name" },
];

const VARIABLE_SOURCES: Array<{ value: string; label: string }> = [
  { value: "input", label: "输入 input" },
  { value: "output", label: "输出 output" },
  { value: "metadata", label: "元数据 metadata" },
  { value: "toolCalls", label: "工具调用 toolCalls" },
  { value: "expectedOutput", label: "期望输出（数据集条目）" },
];

const DEFAULT_RULE: RuleConfig = {
  field: "output",
  op: "contains",
  pattern: "",
  ignoreCase: true,
  scoreName: "规则命中",
  dataType: "BOOLEAN",
  hitValue: 1,
  missValue: 0,
};

const DEFAULT_OUTPUT_DEF: OutputDefinition = {
  dataType: "NUMERIC",
  description: "",
  minValue: 0,
  maxValue: 1,
};

/** 从提示词里抠出 {{变量名}} */
function detectVariables(messages: PromptMessage[]): string[] {
  const names = new Set<string>();
  for (const m of messages) {
    for (const match of m.content.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]);
  }
  return [...names];
}

function jsonText(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return fallback;
  }
}

/** 校验一个 JSON 文本框，空串合法 */
function validateJson(raw: string, label: string): string | null {
  const s = raw.trim();
  if (s === "") return null;
  try {
    JSON.parse(s);
    return null;
  } catch (e) {
    return `${label} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`;
  }
}

function parseOptionalJson(raw: string): unknown {
  const s = raw.trim();
  if (s === "") return undefined;
  return JSON.parse(s);
}

// ============================================================
// 面板
// ============================================================

export default function EvaluatorsPanel() {
  const [evaluators, setEvaluators] = useState<EvaluatorWithLatest[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [versions, setVersions] = useState<EvaluatorVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 创建
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<EvaluatorType>("RULE");
  const [newDesc, setNewDesc] = useState("");

  // 编辑器状态（选中评测器后初始化）
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [ruleConfig, setRuleConfig] = useState<RuleConfig>(DEFAULT_RULE);
  const [ruleSchemaText, setRuleSchemaText] = useState("");
  const [promptMessages, setPromptMessages] = useState<PromptMessage[]>([
    { role: "system", content: "你是一个严格的评测裁判。请根据要求对输出打分。" },
    { role: "user", content: "用户输入：\n{{input}}\n\n模型输出：\n{{output}}\n\n请判断该输出是否准确回答了用户输入。" },
  ]);
  const [outputDef, setOutputDef] = useState<OutputDefinition>(DEFAULT_OUTPUT_DEF);
  const [categoriesText, setCategoriesText] = useState("");
  const [variableMapping, setVariableMapping] = useState<VariableMapping[]>([]);
  const [modelOverride, setModelOverride] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 试跑
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewInput, setPreviewInput] = useState('{"question": "1+1=?"}');
  const [previewOutput, setPreviewOutput] = useState("答案是 2。");
  const [previewMetadata, setPreviewMetadata] = useState("");
  const [previewExpected, setPreviewExpected] = useState("");
  const [previewResult, setPreviewResult] = useState<EvalPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const selected = useMemo(
    () => evaluators.find((e) => e.id === selectedId) ?? null,
    [evaluators, selectedId],
  );

  const loadEvaluators = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await lfApi.evaluators.list();
      setEvaluators(list);
      setSelectedId((prev) => (prev && list.some((e) => e.id === prev) ? prev : (list[0]?.id ?? null)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvaluators();
  }, [loadEvaluators]);

  /** 选中变化时把最新版本灌进表单 */
  useEffect(() => {
    if (!selected) return;
    setName(selected.name);
    setDescription(selected.description ?? "");
    setFormError(null);
    setPreviewResult(null);

    const latest = selected.latest;
    if (!latest) {
      // 新建的评测器还没有版本：给出默认值
      setRuleConfig(DEFAULT_RULE);
      setRuleSchemaText("");
      setOutputDef(DEFAULT_OUTPUT_DEF);
      setCategoriesText("");
      setVariableMapping([]);
      setModelOverride("");
      setVersions([]);
      return;
    }

    const rule = parseJson<RuleConfig | null>(latest.rule_config, null);
    if (rule) {
      setRuleConfig(rule);
      setRuleSchemaText(rule.schema ? jsonText(rule.schema) : "");
    }
    const messages = parseJson<PromptMessage[] | null>(latest.prompt_messages, null);
    if (messages && messages.length > 0) setPromptMessages(messages);
    const def = parseJson<OutputDefinition | null>(latest.output_definition, null);
    if (def) {
      setOutputDef(def);
      setCategoriesText(def.dataType === "CATEGORICAL" ? def.categories.join(", ") : "");
    }
    const mapping = parseJson<VariableMapping[] | null>(latest.variable_mapping, null);
    if (mapping) setVariableMapping(mapping);
    setModelOverride(latest.model ?? "");

    void lfApi.evaluators.versions(selected.id).then(setVersions).catch(() => setVersions([]));
  }, [selected]);

  // 提示词变量变化时，同步变量映射列表（保留已有的来源选择）
  const detectedVars = useMemo(() => detectVariables(promptMessages), [promptMessages]);
  useEffect(() => {
    setVariableMapping((prev) =>
      detectedVars.map((v) => prev.find((m) => m.templateVariable === v) ?? { templateVariable: v, sourceField: v === "input" ? "input" : v === "output" ? "output" : "metadata", jsonSelector: null }),
    );
  }, [detectedVars.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 创建 / 删除 ----------

  const createEvaluator = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("评测器名称不能为空");
      return;
    }
    try {
      const created = await lfApi.evaluators.create({
        name: trimmed,
        type: newType,
        description: newDesc.trim() || null,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      setNewType("RULE");
      await loadEvaluators();
      setSelectedId(created.id);
      setNotice("已创建。下一步在里面填好定义并保存为第一个版本。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteEvaluator = async (target: EvaluatorWithLatest) => {
    if (!window.confirm(`删除评测器「${target.name}」？其所有版本与它产出的分数关联都会被移除。`)) return;
    try {
      await lfApi.evaluators.remove(target.id);
      await loadEvaluators();
      setNotice("已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---------- 保存新版本 ----------

  const saveVersion = async () => {
    if (!selected) return;
    setFormError(null);

    // 先做本地校验，把错误挡在写库之前
    if (!name.trim()) {
      setFormError("名称不能为空");
      return;
    }

    if (selected.type === "RULE") {
      const opDef = RULE_OPS.find((o) => o.value === ruleConfig.op);
      if (!ruleConfig.scoreName.trim()) {
        setFormError("分数名不能为空");
        return;
      }
      if (opDef?.needsPattern && !ruleConfig.pattern) {
        setFormError("该算子需要填写匹配内容");
        return;
      }
      if (opDef?.needsThreshold && (ruleConfig.threshold === undefined || ruleConfig.threshold === null)) {
        setFormError("该算子需要填写长度阈值");
        return;
      }
      const schemaErr = validateJson(ruleSchemaText, "JSON Schema");
      if (schemaErr) {
        setFormError(schemaErr);
        return;
      }
      if (ruleConfig.op === "regex" || ruleConfig.op === "not_regex") {
        try {
          new RegExp(ruleConfig.pattern ?? "");
        } catch (e) {
          setFormError(`正则表达式不合法：${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
    } else {
      if (promptMessages.length === 0 || promptMessages.every((m) => !m.content.trim())) {
        setFormError("提示词不能为空");
        return;
      }
      const missing = detectedVars.filter((v) => !variableMapping.some((m) => m.templateVariable === v));
      if (missing.length > 0) {
        setFormError(`提示词里的变量还没指定取值来源：${missing.join(", ")}`);
        return;
      }
      if (outputDef.dataType === "CATEGORICAL" && outputDef.categories.length === 0) {
        setFormError("分类输出至少要有一个类别");
        return;
      }
    }

    setSaving(true);
    try {
      await lfApi.evaluators.update(selected.id, {
        name: name.trim(),
        description: description.trim() || null,
      });

      await lfApi.evaluators.createVersion(
        selected.type === "RULE"
          ? {
              evaluatorId: selected.id,
              ruleConfig: {
                ...ruleConfig,
                schema: ruleSchemaText.trim() ? JSON.parse(ruleSchemaText) : undefined,
              },
            }
          : {
              evaluatorId: selected.id,
              promptMessages,
              outputDefinition: outputDef,
              variableMapping,
              model: modelOverride.trim() || null,
            },
      );

      await loadEvaluators();
      setNotice("已保存为新版本");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // ---------- 试跑 ----------

  const runPreview = async () => {
    if (!selected) return;
    setPreviewError(null);
    setPreviewResult(null);
    for (const [label, raw] of [
      ["输入", previewInput],
      ["输出", previewOutput],
      ["元数据", previewMetadata],
      ["期望输出", previewExpected],
    ] as const) {
      const err = validateJson(raw, label);
      if (err) {
        setPreviewError(err);
        return;
      }
    }
    setPreviewing(true);
    try {
      const result = await lfApi.eval.preview({
        evaluatorId: selected.id,
        target: {
          input: parseOptionalJson(previewInput),
          output: parseOptionalJson(previewOutput),
          metadata: parseOptionalJson(previewMetadata),
          expectedOutput: parseOptionalJson(previewExpected),
        },
      });
      setPreviewResult(result);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewing(false);
    }
  };

  // ---------- 渲染 ----------

  return (
    <div className="flex flex-col">
      <PageHeader
        title="评测器"
        description="两类评测规则：规则型（纯函数判定，不需要模型）与 LLM 型（提示词 + 变量映射 + 结构化输出，让模型当裁判）。保存会产生新版本，执行时总用最新版本。"
        actions={
          <>
            <Button onClick={() => void loadEvaluators()}>刷新</Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              新建评测器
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
        {/* 左：列表 */}
        <div className="flex w-60 shrink-0 flex-col gap-2">
          {loading ? (
            <Spinner />
          ) : evaluators.length === 0 ? (
            <EmptyState title="还没有评测器" description="新建一个，然后填好定义并保存版本。" />
          ) : (
            evaluators.map((e) => (
              <Card
                key={e.id}
                className={cn(
                  "cursor-pointer p-3 transition-colors",
                  e.id === selectedId ? "border-primary-accent ring-1 ring-ring" : "hover:bg-accent/50",
                )}
              >
                <div onClick={() => setSelectedId(e.id)}>
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium" title={e.name}>
                      {e.name}
                    </span>
                    <Badge tone={e.type === "RULE" ? "info" : "success"}>
                      {e.type === "RULE" ? "规则型" : "LLM 型"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-foreground-tertiary">
                    {e.version_count > 0 ? `v${e.latest?.version} · ${e.version_count} 个版本` : "还没有版本"}
                  </p>
                </div>
              </Card>
            ))
          )}
        </div>

        {/* 右：编辑器 */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {!selected ? (
            <EmptyState title="未选择评测器" description="从左侧选择一个，或先新建一个。" />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Badge tone={selected.type === "RULE" ? "info" : "success"}>
                  {selected.type === "RULE" ? "规则型" : "LLM 型"}
                </Badge>
                {selected.version_count > 0 ? (
                  <span className="text-xs text-muted-foreground">当前最新 v{selected.latest?.version}</span>
                ) : (
                  <span className="text-xs text-warning">还没有版本，执行时会报错，请先保存</span>
                )}
                <div className="ml-auto flex items-center gap-1">
                  <Button size="sm" onClick={() => setPreviewOpen(true)} disabled={selected.version_count === 0}>
                    试跑
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void deleteEvaluator(selected)}>
                    删除
                  </Button>
                </div>
              </div>

              {formError ? <ErrorNote message={formError} /> : null}

              <Card className="p-4">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="名称">
                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="说明" hint="可选">
                    <Input value={description} onChange={(e) => setDescription(e.target.value)} />
                  </Field>
                </div>
              </Card>

              {selected.type === "RULE" ? (
                <RuleEditor
                  config={ruleConfig}
                  onChange={setRuleConfig}
                  schemaText={ruleSchemaText}
                  onSchemaTextChange={setRuleSchemaText}
                />
              ) : (
                <LlmEditor
                  messages={promptMessages}
                  onMessagesChange={setPromptMessages}
                  outputDef={outputDef}
                  onOutputDefChange={setOutputDef}
                  categoriesText={categoriesText}
                  onCategoriesTextChange={setCategoriesText}
                  variableMapping={variableMapping}
                  onVariableMappingChange={setVariableMapping}
                  detectedVars={detectedVars}
                  modelOverride={modelOverride}
                  onModelOverrideChange={setModelOverride}
                />
              )}

              <div className="flex items-center gap-2">
                <Button variant="primary" onClick={() => void saveVersion()} disabled={saving}>
                  {saving ? "保存中…" : "保存为新版本"}
                </Button>
                <span className="text-[11px] text-muted-foreground">
                  不会覆盖历史版本；执行评测时取最新版本
                </span>
              </div>

              {/* 版本历史 */}
              <div className="mt-2">
                <h3 className="pb-2 text-xs font-bold text-foreground-secondary">版本历史</h3>
                {versions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无版本</p>
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <Th className="w-16">版本</Th>
                        <Th className="w-40">保存时间</Th>
                        <Th>摘要</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {versions.map((v, idx) => (
                        <Tr key={v.id}>
                          <Td>
                            v{v.version}
                            {idx === 0 ? <Badge className="ml-1">最新</Badge> : null}
                          </Td>
                          <Td className="text-[11px] text-muted-foreground">{formatTime(v.created_at)}</Td>
                          <Td>
                            <span className="text-[11px] text-foreground-secondary">
                              {selected.type === "RULE"
                                ? describeRule(parseJson<RuleConfig | null>(v.rule_config, null))
                                : describeLlm(
                                    parseJson<PromptMessage[] | null>(v.prompt_messages, null),
                                    parseJson<OutputDefinition | null>(v.output_definition, null),
                                  )}
                            </span>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 新建对话框 */}
      <Modal
        open={createOpen}
        title="新建评测器"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void createEvaluator()}>
              创建
            </Button>
          </>
        }
      >
        <Field label="名称">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：是否回答了问题" autoFocus />
        </Field>
        <Field
          label="类型"
          hint="创建后不可更改：类型决定了版本的语义（规则配置 or 提示词），换类型请新建"
        >
          <Select value={newType} onChange={(e) => setNewType(e.target.value as EvaluatorType)}>
            <option value="RULE">规则型（纯函数判定，不需要模型）</option>
            <option value="LLM_AS_JUDGE">LLM 型（用模型做裁判）</option>
          </Select>
        </Field>
        <Field label="说明" hint="可选">
          <Textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
        </Field>
      </Modal>

      {/* 试跑对话框 */}
      <Modal
        open={previewOpen}
        title="试跑评测器"
        onClose={() => setPreviewOpen(false)}
        width={760}
        footer={
          <>
            <Button onClick={() => setPreviewOpen(false)}>关闭</Button>
            <Button variant="primary" onClick={() => void runPreview()} disabled={previewing}>
              {previewing ? "执行中…" : "运行"}
            </Button>
          </>
        }
      >
        <p className="text-[11px] text-muted-foreground">
          试跑不写库，只把判定结果返回给你看。输入框里填 JSON（空着表示该字段为空）。
        </p>
        {previewError ? <ErrorNote message={previewError} /> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="输入 input">
            <Textarea value={previewInput} onChange={(e) => setPreviewInput(e.target.value)} />
          </Field>
          <Field label="输出 output">
            <Textarea value={previewOutput} onChange={(e) => setPreviewOutput(e.target.value)} />
          </Field>
          <Field label="元数据 metadata">
            <Textarea value={previewMetadata} onChange={(e) => setPreviewMetadata(e.target.value)} />
          </Field>
          <Field label="期望输出 expectedOutput" hint="仅在评测数据集条目时有值">
            <Textarea value={previewExpected} onChange={(e) => setPreviewExpected(e.target.value)} />
          </Field>
        </div>

        {previewResult ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3">
            <span className="text-xs font-medium">判定结果</span>
            {previewResult.drafts.map((d, i) => (
              <div key={i} className="flex items-start gap-2 text-xs">
                <Badge tone={d.dataType === "BOOLEAN" ? (d.value ? "success" : "danger") : "info"}>
                  {d.dataType === "BOOLEAN" ? (d.value ? "命中" : "未命中") : String(d.value ?? d.stringValue ?? "")}
                </Badge>
                <span className="font-medium">{d.name}</span>
                {d.comment ? <span className="text-muted-foreground">{d.comment}</span> : null}
              </div>
            ))}
            {previewResult.variables ? (
              <details className="mt-1">
                <summary className="cursor-pointer text-[11px] text-muted-foreground">
                  实际填入提示词的变量（排查"变量没进去"时看这里）
                </summary>
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[11px] text-foreground-secondary">
                  {JSON.stringify(previewResult.variables, null, 2)}
                </pre>
              </details>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

// ============================================================
// 规则型编辑器
// ============================================================

function RuleEditor({
  config,
  onChange,
  schemaText,
  onSchemaTextChange,
}: {
  config: RuleConfig;
  onChange: (c: RuleConfig) => void;
  schemaText: string;
  onSchemaTextChange: (s: string) => void;
}) {
  const opDef = RULE_OPS.find((o) => o.value === config.op);
  const set = (patch: Partial<RuleConfig>) => onChange({ ...config, ...patch });

  return (
    <Card className="flex flex-col gap-3 p-4">
      <span className="text-xs font-bold text-foreground-secondary">判定规则</span>

      <div className="grid grid-cols-2 gap-3">
        <Field label="判定对象" hint="取被评测对象的哪个字段">
          <Select value={config.field} onChange={(e) => set({ field: e.target.value as RuleConfig["field"] })}>
            {RULE_FIELDS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="算子">
          <Select value={config.op} onChange={(e) => set({ op: e.target.value as EvaluatorRuleOp })}>
            {RULE_OPS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {opDef?.needsPattern ? (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={config.op === "equals" ? "比较值（JSON 或纯文本）" : "匹配内容"}
            hint={config.op === "regex" || config.op === "not_regex" ? "JavaScript 正则，不加斜杠定界符" : undefined}
          >
            <Input value={config.pattern ?? ""} onChange={(e) => set({ pattern: e.target.value })} />
          </Field>
          <Field label="忽略大小写">
            <Select
              value={config.ignoreCase ? "yes" : "no"}
              onChange={(e) => set({ ignoreCase: e.target.value === "yes" })}
            >
              <option value="yes">是</option>
              <option value="no">否</option>
            </Select>
          </Field>
        </div>
      ) : null}

      {opDef?.needsThreshold ? (
        <Field label="长度阈值" hint="字符串按字符数，数组按元素数，对象按键数">
          <Input
            type="number"
            value={config.threshold ?? 0}
            onChange={(e) => set({ threshold: Number(e.target.value) })}
          />
        </Field>
      ) : null}

      {opDef?.needsSchema ? (
        <Field label="JSON Schema" hint="支持 type / required / properties / items / enum / minimum / maximum 等常用关键字">
          <Textarea
            className="min-h-[140px]"
            value={schemaText}
            onChange={(e) => onSchemaTextChange(e.target.value)}
            placeholder={'{\n  "type": "object",\n  "required": ["answer"]\n}'}
          />
        </Field>
      ) : null}

      <div className="grid grid-cols-3 gap-3">
        <Field label="分数名">
          <Input value={config.scoreName} onChange={(e) => set({ scoreName: e.target.value })} />
        </Field>
        <Field label="分数类型">
          <Select
            value={config.dataType}
            onChange={(e) => set({ dataType: e.target.value as ScoreDataType })}
          >
            <option value="BOOLEAN">布尔（命中 1 / 未命中 0）</option>
            <option value="NUMERIC">数值</option>
            <option value="CATEGORICAL">分类（命中 / 未命中）</option>
            <option value="TEXT">文本（记录判定说明）</option>
          </Select>
        </Field>
        {config.dataType === "NUMERIC" ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label="命中给">
              <Input
                type="number"
                value={config.hitValue ?? 1}
                onChange={(e) => set({ hitValue: Number(e.target.value) })}
              />
            </Field>
            <Field label="未命中给">
              <Input
                type="number"
                value={config.missValue ?? 0}
                onChange={(e) => set({ missValue: Number(e.target.value) })}
              />
            </Field>
          </div>
        ) : (
          <Field label="备注" hint="会拼在分数的 comment 里">
            <Input value={config.comment ?? ""} onChange={(e) => set({ comment: e.target.value })} />
          </Field>
        )}
      </div>
    </Card>
  );
}

// ============================================================
// LLM 型编辑器
// ============================================================

function LlmEditor({
  messages,
  onMessagesChange,
  outputDef,
  onOutputDefChange,
  categoriesText,
  onCategoriesTextChange,
  variableMapping,
  onVariableMappingChange,
  detectedVars,
  modelOverride,
  onModelOverrideChange,
}: {
  messages: PromptMessage[];
  onMessagesChange: (m: PromptMessage[]) => void;
  outputDef: OutputDefinition;
  onOutputDefChange: (d: OutputDefinition) => void;
  categoriesText: string;
  onCategoriesTextChange: (s: string) => void;
  variableMapping: VariableMapping[];
  onVariableMappingChange: (m: VariableMapping[]) => void;
  detectedVars: string[];
  modelOverride: string;
  onModelOverrideChange: (s: string) => void;
}) {
  const setMessage = (index: number, patch: Partial<PromptMessage>) => {
    const next = messages.slice();
    next[index] = { ...next[index], ...patch };
    onMessagesChange(next);
  };

  const setOutputDataType = (dataType: ScoreDataType) => {
    if (dataType === "NUMERIC") {
      onOutputDefChange({ dataType: "NUMERIC", description: "", minValue: 0, maxValue: 1 });
    } else if (dataType === "BOOLEAN") {
      onOutputDefChange({ dataType: "BOOLEAN", description: "" });
    } else if (dataType === "CATEGORICAL") {
      onOutputDefChange({ dataType: "CATEGORICAL", description: "", categories: [], allowMultiple: false });
    }
  };

  return (
    <>
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-foreground-secondary">提示词</span>
          <span className="text-[11px] text-muted-foreground">
            用 {"{{变量名}}"} 引用被评测对象的字段；system 只能放在第一条
          </span>
        </div>

        {messages.map((m, idx) => (
          <div key={idx} className="flex flex-col gap-1 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
              <Select
                className="w-32"
                value={m.role}
                onChange={(e) => setMessage(idx, { role: e.target.value as PromptMessage["role"] })}
              >
                <option value="system" disabled={idx > 0}>
                  system
                </option>
                <option value="user">user</option>
                <option value="assistant">assistant</option>
              </Select>
              <div className="ml-auto flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const next = messages.slice();
                    next.splice(idx + 1, 0, { role: "user", content: "" });
                    onMessagesChange(next);
                  }}
                >
                  下方插入
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={messages.length <= 1}
                  onClick={() => onMessagesChange(messages.filter((_, i) => i !== idx))}
                >
                  删除
                </Button>
              </div>
            </div>
            <Textarea value={m.content} onChange={(e) => setMessage(idx, { content: e.target.value })} />
          </div>
        ))}

        <Button
          size="sm"
          onClick={() => onMessagesChange([...messages, { role: "user", content: "" }])}
        >
          添加消息
        </Button>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <span className="text-xs font-bold text-foreground-secondary">输出定义</span>
        <div className="grid grid-cols-3 gap-3">
          <Field label="分数类型">
            <Select
              value={outputDef.dataType}
              onChange={(e) => setOutputDataType(e.target.value as ScoreDataType)}
            >
              <option value="NUMERIC">数值</option>
              <option value="BOOLEAN">布尔</option>
              <option value="CATEGORICAL">分类</option>
            </Select>
          </Field>

          {outputDef.dataType === "NUMERIC" ? (
            <>
              <Field label="最小值">
                <Input
                  type="number"
                  value={outputDef.minValue ?? 0}
                  onChange={(e) =>
                    onOutputDefChange({ ...outputDef, minValue: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="最大值">
                <Input
                  type="number"
                  value={outputDef.maxValue ?? 1}
                  onChange={(e) =>
                    onOutputDefChange({ ...outputDef, maxValue: Number(e.target.value) })
                  }
                />
              </Field>
            </>
          ) : null}

          {outputDef.dataType === "CATEGORICAL" ? (
            <>
              <Field label="类别" hint="用英文逗号分隔" className="col-span-2">
                <Input
                  value={categoriesText}
                  onChange={(e) => {
                    onCategoriesTextChange(e.target.value);
                    onOutputDefChange({
                      ...outputDef,
                      categories: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    });
                  }}
                  placeholder="优秀, 一般, 差"
                />
              </Field>
              <Field label="允许多选">
                <Select
                  value={outputDef.allowMultiple ? "yes" : "no"}
                  onChange={(e) =>
                    onOutputDefChange({ ...outputDef, allowMultiple: e.target.value === "yes" })
                  }
                >
                  <option value="no">否（单选，产出 1 条分）</option>
                  <option value="yes">是（多选，每个命中的类别各产出 1 条分）</option>
                </Select>
              </Field>
            </>
          ) : null}
        </div>

        <Field label="评分标准说明" hint="会写进给模型的 schema，影响它怎么打分">
          <Textarea
            className="min-h-[70px]"
            value={outputDef.description ?? ""}
            onChange={(e) => onOutputDefChange({ ...outputDef, description: e.target.value })}
            placeholder="例如：回答是否直接、准确且没有编造信息。1 分表示完全正确，0 分表示完全错误。"
          />
        </Field>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-foreground-secondary">变量映射</span>
          <span className="text-[11px] text-muted-foreground">
            提示词里检测到的变量 → 取哪个字段
          </span>
        </div>

        {detectedVars.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            提示词里还没有 {"{{变量}}"}。若不需要外部数据（比如只评输出本身），可以不管这一栏。
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {detectedVars.map((v) => {
              const mapping = variableMapping.find((m) => m.templateVariable === v);
              return (
                <div key={v} className="flex items-center gap-2">
                  <code className="w-40 shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-[11px]">
                    {`{{${v}}}`}
                  </code>
                  <Select
                    className="w-48"
                    value={mapping?.sourceField ?? "output"}
                    onChange={(e) =>
                      onVariableMappingChange(
                        variableMapping.map((m) =>
                          m.templateVariable === v ? { ...m, sourceField: e.target.value } : m,
                        ),
                      )
                    }
                  >
                    {VARIABLE_SOURCES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    className="flex-1"
                    placeholder="可选：JSON 路径，如 usage.total（留空表示整取）"
                    value={mapping?.jsonSelector ?? ""}
                    onChange={(e) =>
                      onVariableMappingChange(
                        variableMapping.map((m) =>
                          m.templateVariable === v
                            ? { ...m, jsonSelector: e.target.value.trim() || null }
                            : m,
                        ),
                      )
                    }
                  />
                </div>
              );
            })}
          </div>
        )}

        <Field
          label="单独指定裁判模型"
          hint="留空则用「设置」里的全局评测模型。可以让不同评测器用不同模型（例如严格的用强模型）"
        >
          <Input value={modelOverride} onChange={(e) => onModelOverrideChange(e.target.value)} />
        </Field>
      </Card>
    </>
  );
}

// ============================================================
// 版本摘要
// ============================================================

function describeRule(rule: RuleConfig | null): string {
  if (!rule) return "（规则配置缺失）";
  const op = RULE_OPS.find((o) => o.value === rule.op)?.label ?? rule.op;
  const pattern = rule.pattern ? `「${rule.pattern}」` : "";
  return `${rule.field} ${op} ${pattern} → 分数「${rule.scoreName}」(${rule.dataType})`;
}

function describeLlm(
  messages: PromptMessage[] | null,
  def: OutputDefinition | null,
): string {
  const msgCount = messages?.length ?? 0;
  const out = def
    ? def.dataType === "CATEGORICAL"
      ? `分类[${def.categories.join("/")}]`
      : def.dataType === "NUMERIC"
        ? `数值 ${def.minValue ?? 0}~${def.maxValue ?? 1}`
        : "布尔"
    : "输出定义缺失";
  return `${msgCount} 条消息 → ${out}`;
}
