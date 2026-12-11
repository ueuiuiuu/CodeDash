/**
 * 设置面板
 *
 * 两项配置：
 *   1. 评测专用模型 —— 与主对话模型解耦。让评测用一个更便宜/更稳定的模型是常见需求，
 *      而且评测会反复调用，用主对话模型既贵又不合适。
 *   2. 按项目开关追踪采集 —— 默认全开。关掉之后 agent-core 仍会上报，
 *      但主进程的采集闸门会直接丢弃（判定只在一处，见 main.ts 的 host handler）。
 *
 * 「从当前对话配置带入」这个按钮是为了省去手敲：UDASH 的主对话模型配置存在渲染层的
 * localStorage 里（主进程读不到），所以由渲染层读出来交给用户确认。
 */

import { useCallback, useEffect, useState } from "react";

import type { EvalModelConfig, ResolvedEvalConnection, TraceSetting } from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Table,
  Td,
  Textarea,
  Th,
  Tr,
  formatTime,
} from "../ui-kit";

/** UDASH 主对话设置在 localStorage 里的键（与 App.tsx 的 STORAGE_KEY 一致） */
const UDASH_SETTINGS_KEY = "udash_settings";

type UdashSettingsSnapshot = {
  llmTaskDetectionEnabled?: boolean;
  [key: string]: unknown;
};

export default function SettingsPanel({ defaultWorkspaceRoot }: { defaultWorkspaceRoot: string }) {
  const [config, setConfig] = useState<EvalModelConfig | null>(null);
  const [traceSettings, setTraceSettings] = useState<TraceSetting[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 表单
  const [mode, setMode] = useState<"inherit" | "custom">("inherit");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [paramsText, setParamsText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  /** 评测实际会用的模型（可能是继承来的），用于在界面上明确显示 */
  const [resolved, setResolved] = useState<ResolvedEvalConnection | null>(null);

  // 追踪开关
  const [newWorkspace, setNewWorkspace] = useState(defaultWorkspaceRoot);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfg, settings, resolvedConn] = await Promise.all([
        lfApi.evalModel.get(),
        lfApi.traceSettings.list(),
        lfApi.evalModel.resolved(),
      ]);
      setConfig(cfg);
      setTraceSettings(settings);
      setResolved(resolvedConn);
      setMode((cfg?.mode as "inherit" | "custom") ?? "inherit");
      if (cfg) {
        setBaseUrl(cfg.base_url ?? "");
        setApiKey(cfg.api_key ?? "");
        setModel(cfg.model ?? "");
        setParamsText(cfg.model_params ?? "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 从 UDASH 的对话设置里读 baseUrl / apiKey / model 填进表单 */
  const fillFromUdash = () => {
    try {
      const raw = localStorage.getItem(UDASH_SETTINGS_KEY);
      if (!raw) {
        setFormError("读不到 UDASH 的对话设置（可能还没配置过模型）");
        return;
      }
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const url = String(parsed.llmBaseUrl ?? parsed.baseUrl ?? "");
      const key = String(parsed.llmApiKey ?? parsed.apiKey ?? "");
      const mdl = String(parsed.llmModel ?? parsed.model ?? "");
      if (!url && !mdl) {
        setFormError(
          "UDASH 的对话设置里没有找到模型配置字段。请在「设置」里确认主对话模型已配置，或手动填写下面的字段。",
        );
        return;
      }
      setBaseUrl(url);
      setApiKey(key);
      setModel(mdl);
      setFormError(null);
      setNotice("已带入 UDASH 的对话模型配置，确认无误后点保存");
    } catch (e) {
      setFormError(`读取 UDASH 设置失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const saveConfig = async () => {
    if (mode === "custom") {
      if (!baseUrl.trim()) {
        setFormError("自定义模式下接口地址不能为空");
        return;
      }
      if (!model.trim()) {
        setFormError("自定义模式下模型名称不能为空");
        return;
      }
      const trimmedParams = paramsText.trim();
      if (trimmedParams) {
        try {
          JSON.parse(trimmedParams);
        } catch (e) {
          setFormError(`额外参数不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
    }
    setFormError(null);
    try {
      await lfApi.evalModel.set({
        mode,
        baseUrl: mode === "custom" ? baseUrl.trim() : null,
        apiKey: mode === "custom" ? apiKey.trim() : null,
        model: mode === "custom" ? model.trim() : null,
        modelParams: mode === "custom" && paramsText.trim() ? JSON.parse(paramsText) : undefined,
      });
      setNotice(mode === "inherit" ? "已设为跟随 UDASH 的对话模型" : "已保存自定义评测模型");
      await load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleTrace = async (workspaceRoot: string, enabled: boolean) => {
    try {
      await lfApi.traceSettings.set(workspaceRoot, enabled);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const addWorkspaceSetting = async () => {
    const root = newWorkspace.trim();
    if (!root) return;
    await toggleTrace(root, true);
    setNewWorkspace("");
    setNotice(`已为 ${root} 开启采集`);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="设置"
        description="评测用模型、以及按项目开关追踪采集。"
        actions={<Button onClick={() => void load()}>刷新</Button>}
      />

      {error ? <ErrorNote message={error} /> : null}
      {notice ? (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs text-foreground-secondary">
          <span className="flex-1">{notice}</span>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {/* 评测模型 */}
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-foreground-secondary">评测用的模型</span>
          <div className="ml-auto">
            <Button size="sm" onClick={() => void load()}>
              刷新
            </Button>
          </div>
        </div>

        <Field label="用哪个模型做裁判" hint="规则型评测器不需要模型，只有 LLM 型评测器会用到">
          <Select value={mode} onChange={(e) => setMode(e.target.value as "inherit" | "custom")}>
            <option value="inherit">跟随 UDASH 的对话模型（推荐，不用重复配置）</option>
            <option value="custom">自定义（单独指定一个模型）</option>
          </Select>
        </Field>

        {/* 明确显示"实际会用哪个模型" —— 继承模式下用户最容易不确定的就是这件事 */}
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          {!resolved ? (
            <span className="text-muted-foreground">检查中…</span>
          ) : resolved.ok ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {resolved.apiKeyMasked ? (
                  <Badge tone="success">可用</Badge>
                ) : (
                  <Badge tone="warning">缺少 Key</Badge>
                )}
                <span className="font-mono">{resolved.model}</span>
                <span className="break-all text-muted-foreground">{resolved.baseUrl}</span>
                {resolved.apiKeyMasked ? (
                  <span className="text-muted-foreground">Key {resolved.apiKeyMasked}</span>
                ) : null}
              </div>
              {resolved.apiKeyMasked ? (
                <p className="mt-1 text-muted-foreground">
                  来源：
                  {resolved.source === "inherit"
                    ? "UDASH 的对话模型（实时读取，你在 UDASH 里换模型这里会自动跟着换）"
                    : resolved.source === "custom"
                      ? "下面填的自定义配置"
                      : "本次请求临时指定"}
                </p>
              ) : (
                <p className="mt-1 text-muted-foreground">
                  地址与模型名能读到，但没有 API Key。多数 OpenAI 兼容端点缺 Key 会返回 401，
                  LLM 型评测器会失败；若你用的是本地不需鉴权的服务（如 Ollama），可以忽略这条。
                  要补 Key 请到 UDASH 的设置里配置对话模型，或在这里改成「自定义」并填写。
                </p>
              )}
            </>
          ) : (
            <div className="flex items-start gap-2">
              <Badge tone="danger">不可用</Badge>
              <span className="text-destructive">{resolved.error}</span>
            </div>
          )}
        </div>

        {formError ? <ErrorNote message={formError} /> : null}

        {mode === "inherit" ? (
          <p className="text-[11px] text-muted-foreground">
            评测会直接使用 UDASH 当前的对话模型。若你希望评测用一个更便宜或更稳定的模型
            （评测是批量反复调用的，用对话主力模型既不经济也可能不稳定），改成上面的「自定义」。
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">
                可以先把 UDASH 现有的对话配置带进来当起点，再按需要改
              </span>
              <div className="ml-auto">
                <Button size="sm" onClick={fillFromUdash}>
                  从对话配置带入
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="接口地址" hint="到 /v1 为止，不要带 /chat/completions">
                <Input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </Field>
              <Field label="模型名称">
                <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4o-mini" />
              </Field>
            </div>

            <Field label="API Key" hint="只存在本机的 langfuse.db 里，不会外发">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
            </Field>

            <Field
              label="额外请求参数"
              hint={'可选，JSON。例如 {"temperature": 0} 或 {"top_p": 0.9}'}
            >
              <Textarea
                className="min-h-[60px]"
                value={paramsText}
                onChange={(e) => setParamsText(e.target.value)}
                placeholder='{"temperature": 0}'
              />
            </Field>
          </>
        )}

        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={() => void saveConfig()}>
            保存
          </Button>
          {config ? (
            <span className="text-[11px] text-muted-foreground">
              上次更新：{formatTime(config.updated_at)}
            </span>
          ) : null}
        </div>
      </Card>

      {/* 追踪采集 */}
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-foreground-secondary">追踪采集</span>
          <span className="text-[11px] text-muted-foreground">
            默认全部启用。关掉某个项目后，它在 Runs 里产生的追踪数据会被丢弃。
          </span>
        </div>

        <div className="flex items-end gap-2">
          <Field label="为一个项目单独设置" className="flex-1">
            <Input
              value={newWorkspace}
              onChange={(e) => setNewWorkspace(e.target.value)}
              placeholder="/path/to/project"
            />
          </Field>
          <Button onClick={() => void addWorkspaceSetting()}>开启采集</Button>
        </div>

        {loading ? (
          <Spinner />
        ) : traceSettings.length === 0 ? (
          <EmptyState
            title="还没有单独设置过任何项目"
            description="没有记录的项目的采集是默认开启的。只有你想关掉某个项目时才需要在这里加一条。"
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>工作区</Th>
                <Th className="w-28">采集</Th>
                <Th className="w-40">更新时间</Th>
                <Th className="w-28">操作</Th>
              </tr>
            </thead>
            <tbody>
              {traceSettings.map((s) => (
                <Tr key={s.workspace_root}>
                  <Td>
                    <span className="break-all text-xs">{s.workspace_root}</span>
                  </Td>
                  <Td>
                    <Badge tone={s.enabled ? "success" : "neutral"}>
                      {s.enabled ? "开启" : "已关闭"}
                    </Badge>
                  </Td>
                  <Td className="text-[11px] text-muted-foreground">{formatTime(s.updated_at)}</Td>
                  <Td>
                    <Button size="sm" variant="ghost" onClick={() => void toggleTrace(s.workspace_root, !s.enabled)}>
                      {s.enabled ? "关闭" : "开启"}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
