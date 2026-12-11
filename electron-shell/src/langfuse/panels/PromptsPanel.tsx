/**
 * 提示词管理面板
 *
 * 管的是 UDash 里**所有可覆盖的提示词**：系统提示词（主 / 规划 / 学伴 / 控制台助手 /
 * 子代理）以及每个工具的描述。槽位目录直接取 `store/prompts.ts` 的 PROMPT_DEFS ——
 * 那份定义本来就是"哪些提示词可以被覆盖"的唯一真源，这里不再另抄一份，
 * 以后 agent-core 新增一个可覆盖的提示词，只要在 PROMPT_DEFS 里加一条，这个面板自动就有了。
 *
 * 一个槽位可以存多个版本，每个版本有两个独立的开关：
 *   · **控制台激活**：Langfuse 控制台里跑会话/任务时用这一版。按调用传给 agent-core，
 *     不写全局配置 —— 否则"在控制台试一版提示词"会把主界面聊天的提示词也改掉。
 *   · **推到 UDash**：把这一版写进 UDash 的设置（agent-core 的 config.promptOverrides），
 *     主界面聊天也用它。写的时候走渲染层那套保存函数，和「设置 → 提示词」页是同一条路径，
 *     所以两边不会各写一份互相覆盖。
 *
 * 同一槽位里每个开关最多有一个版本处于打开状态（DB 层保证互斥）。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  PROMPT_DEFS,
  loadPromptOverrides,
  savePromptOverrides,
  type PromptOverrides,
} from "../../store/prompts";
import { agent } from "../../store/agent";
import type { PromptVersion } from "../../store/langfuse-types";
import { lfApi } from "../data/api";
import {
  Badge,
  Button,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Spinner,
  Textarea,
  cn,
  formatTime,
} from "../ui-kit";

const CATEGORY_LABEL: Record<string, string> = {
  system: "系统提示词",
  plan: "规划模式",
  study: "学伴模式",
  subagent: "子代理",
  tool: "工具描述",
};

/** 一次把版本、UDash 当前覆盖、控制台当前覆盖都拿回来 */
type Data = {
  versions: PromptVersion[];
  /** UDash 侧（设置页 / 上一次推送）当前的覆盖 */
  udashOverrides: Record<string, string>;
  /** 控制台侧当前激活的覆盖 */
  consoleOverrides: Record<string, string>;
};

export default function PromptsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeSlot, setActiveSlot] = useState<string>(PROMPT_DEFS[0]?.key ?? "");
  const [categoryFilter, setCategoryFilter] = useState<string>("");

  // 新建 / 编辑版本
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<PromptVersion | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);

  /** 展开看某版的全文 */
  const [previewId, setPreviewId] = useState<string | null>(null);

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const [versions, consoleOverrides] = await Promise.all([
        lfApi.prompts.list(),
        lfApi.prompts.consoleOverrides(),
      ]);
      // UDash 侧读的是渲染层那份存储（与设置页同一份），不是 DB ——
      // 这样"推过去之后又在设置页改了"这种情况能如实显示出来
      const overrides = loadPromptOverrides();
      const udashOverrides: Record<string, string> = {};
      for (const [key, ov] of Object.entries(overrides)) {
        if (ov?.customValue) udashOverrides[key] = ov.customValue;
      }
      setData({ versions, udashOverrides, consoleOverrides });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const slots = useMemo(() => {
    const list = PROMPT_DEFS;
    return categoryFilter ? list.filter((d) => d.category === categoryFilter) : list;
  }, [categoryFilter]);

  const currentDef = PROMPT_DEFS.find((d) => d.key === activeSlot) ?? null;
  const versionsOfSlot = useMemo(
    () => (data?.versions ?? []).filter((v) => v.slot === activeSlot),
    [data, activeSlot],
  );

  const categories = useMemo(() => {
    const set = new Map<string, number>();
    for (const d of PROMPT_DEFS) set.set(d.category, (set.get(d.category) ?? 0) + 1);
    return [...set.entries()];
  }, []);

  /** 每个槽位"有没有被覆盖"，用来在左栏打点（UDash / 控制台各是哪种） */
  const slotState = useCallback(
    (slot: string) => {
      const udash = data?.udashOverrides[slot];
      const consoleOn = data?.consoleOverrides[slot];
      return {
        udash: udash !== undefined,
        console: consoleOn !== undefined,
        count: (data?.versions ?? []).filter((v) => v.slot === slot).length,
      };
    },
    [data],
  );

  // ---------- 操作 ----------

  const openEditor = (target: PromptVersion | null, seedFromDefault = false) => {
    setEditing(target);
    setDraftName(target?.name ?? `v${versionsOfSlot.length + 1}`);
    setDraftContent(
      target?.content ?? (seedFromDefault ? (currentDef?.defaultValue ?? "") : ""),
    );
    setDraftNote(target?.note ?? "");
    setDraftError(null);
    setEditorOpen(true);
  };

  const saveVersion = async () => {
    if (!currentDef) return;
    if (!draftName.trim()) {
      setDraftError("版本名不能为空");
      return;
    }
    if (!draftContent.trim()) {
      setDraftError("内容不能为空");
      return;
    }
    setDraftError(null);
    try {
      if (editing) {
        await lfApi.prompts.update(editing.id, {
          name: draftName.trim(),
          content: draftContent,
          note: draftNote.trim() || null,
        });
      } else {
        await lfApi.prompts.create({
          slot: currentDef.key,
          name: draftName.trim(),
          content: draftContent,
          note: draftNote.trim() || null,
        });
      }
      setEditorOpen(false);
      await load({ silent: true });
    } catch (e) {
      setDraftError(e instanceof Error ? e.message : String(e));
    }
  };

  const setActive = async (v: PromptVersion, target: "console" | "udash", active: boolean) => {
    try {
      await lfApi.prompts.setActive(v.id, target, active);
      if (target === "udash" && active) {
        // 推到 UDash：走和「设置 → 提示词」完全一样的保存路径
        // （localStorage + config/set），否则两边会各存一份、互相覆盖
        const overrides: PromptOverrides = loadPromptOverrides();
        overrides[v.slot] = { customValue: v.content };
        savePromptOverrides(overrides);
        await agent.request("config/set", { promptOverrides: overrides }).catch(() => {});
        setNotice(
          `已把「${v.name}」推到 UDash：${v.slot} 现在是这一版。要还原，在「设置 → 提示词」里恢复默认即可。`,
        );
      } else if (target === "udash" && !active) {
        // 取消推送 = 该槽位恢复默认（不删版本，只是不再用它）
        const overrides: PromptOverrides = loadPromptOverrides();
        overrides[v.slot] = { customValue: null };
        savePromptOverrides(overrides);
        await agent.request("config/set", { promptOverrides: overrides }).catch(() => {});
        setNotice(`已取消推送：${v.slot} 在 UDash 里恢复默认`);
      }
      await load({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const removeVersion = async (v: PromptVersion) => {
    if (!window.confirm(`删除版本「${v.name}」？`)) return;
    try {
      await lfApi.prompts.remove(v.id);
      await load({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const udashNow = data?.udashOverrides[activeSlot];
  const consoleNow = data?.consoleOverrides[activeSlot];

  return (
    <div className="flex flex-col">
      <PageHeader
        title="提示词管理"
        description="UDash 里所有可覆盖的提示词：系统提示词（主 / 规划 / 学伴 / 控制台助手 / 子代理）与每个工具的描述。一个槽位可以存多个版本；「控制台激活」让控制台里跑的会话用它，「推到 UDash」让主界面聊天也用它。"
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

      {loading && !data ? (
        <Spinner />
      ) : (
        <div className="flex min-h-0 gap-4">
          {/* 左：槽位 */}
          <div className="flex w-72 shrink-0 flex-col gap-2">
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setCategoryFilter("")}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-[11px]",
                  !categoryFilter ? "border-primary-accent bg-accent/40" : "border-border hover:bg-accent/30",
                )}
              >
                全部 {PROMPT_DEFS.length}
              </button>
              {categories.map(([cat, n]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={cn(
                    "rounded-md border px-2 py-0.5 text-[11px]",
                    categoryFilter === cat
                      ? "border-primary-accent bg-accent/40"
                      : "border-border hover:bg-accent/30",
                  )}
                >
                  {CATEGORY_LABEL[cat] ?? cat} {n}
                </button>
              ))}
            </div>
            <div className="flex max-h-[calc(100vh-16rem)] flex-col gap-1 overflow-auto pr-1">
              {slots.map((d) => {
                const st = slotState(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => setActiveSlot(d.key)}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-md border px-2.5 py-1.5 text-left",
                      d.key === activeSlot
                        ? "border-primary-accent bg-accent/40"
                        : "border-border hover:bg-accent/30",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">{d.label}</span>
                      {st.count > 0 ? <Badge tone="neutral">{st.count} 版</Badge> : null}
                    </span>
                    <span className="truncate text-[10px] text-muted-foreground">{d.key}</span>
                    <span className="flex flex-wrap gap-1 text-[10px]">
                      {st.console ? <Badge tone="info">控制台已激活</Badge> : null}
                      {st.udash ? <Badge tone="success">UDash 在用</Badge> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 右：该槽位的版本 */}
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {!currentDef ? (
              <EmptyState title="选一个槽位" description="左边列出一个可覆盖的提示词。" />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  <span className="font-medium text-foreground">{currentDef.label}</span>
                  <code className="text-[11px] text-muted-foreground">{currentDef.key}</code>
                  {currentDef.toolSignature ? (
                    <code className="text-[11px] text-muted-foreground">{currentDef.toolSignature}</code>
                  ) : null}
                  <Button size="sm" className="ml-auto" onClick={() => openEditor(null, true)}>
                    以默认值为基础新建版本
                  </Button>
                  <Button size="sm" onClick={() => openEditor(null)}>
                    新建空白版本
                  </Button>
                </div>

                <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                  <span>
                    UDash 当前：
                    {udashNow ? <span className="text-foreground">已被覆盖（{udashNow.length} 字）</span> : "用默认"}
                  </span>
                  <span>
                    控制台当前：
                    {consoleNow ? (
                      <span className="text-foreground">已激活某版（{consoleNow.length} 字）</span>
                    ) : (
                      "跟随 UDash / 默认"
                    )}
                  </span>
                </div>

                <details className="rounded-md border border-border bg-card/60 px-3 py-2 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    看内置默认值（{currentDef.defaultValue.length} 字）
                  </summary>
                  <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] text-foreground-secondary">
                    {currentDef.defaultValue}
                  </pre>
                </details>

                {versionsOfSlot.length === 0 ? (
                  <EmptyState
                    title="这个槽位还没有版本"
                    description="「以默认值为基础新建版本」是最常用的起点：改几处、存成一个新版本，再决定它在哪边生效。"
                  />
                ) : (
                  <div className="flex flex-col gap-2">
                    {versionsOfSlot.map((v) => {
                      const isUdashCurrent = udashNow === v.content;
                      return (
                        <div
                          key={v.id}
                          className={cn(
                            "flex flex-col gap-1.5 rounded-md border px-3 py-2",
                            v.active_in_console || v.pushed_to_udash
                              ? "border-primary-accent/60 bg-accent/20"
                              : "border-border bg-card/60",
                          )}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-medium text-foreground">{v.name}</span>
                            {v.active_in_console ? <Badge tone="info">控制台激活</Badge> : null}
                            {v.pushed_to_udash ? <Badge tone="success">已推到 UDash</Badge> : null}
                            {v.pushed_to_udash && !isUdashCurrent ? (
                              <Badge tone="warning">UDash 里已被改过</Badge>
                            ) : null}
                            <span className="text-[10px] text-muted-foreground">
                              {v.content.length} 字 · {formatTime(v.created_at)}
                            </span>
                          </div>
                          {v.note ? (
                            <div className="text-[11px] text-muted-foreground">{v.note}</div>
                          ) : null}
                          <div className="flex flex-wrap gap-1">
                            <Button
                              size="sm"
                              variant={v.active_in_console ? "primary" : "secondary"}
                              onClick={() => void setActive(v, "console", !v.active_in_console)}
                            >
                              {v.active_in_console ? "取消控制台激活" : "在控制台激活"}
                            </Button>
                            <Button
                              size="sm"
                              variant={v.pushed_to_udash ? "primary" : "secondary"}
                              onClick={() => void setActive(v, "udash", !v.pushed_to_udash)}
                            >
                              {v.pushed_to_udash ? "取消推送到 UDash" : "推到 UDash"}
                            </Button>
                            <Button size="sm" onClick={() => setPreviewId(previewId === v.id ? null : v.id)}>
                              {previewId === v.id ? "收起全文" : "看全文"}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => openEditor(v)}>
                              编辑
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => void removeVersion(v)}>
                              删除
                            </Button>
                          </div>
                          {previewId === v.id ? (
                            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 text-[11px] text-foreground-secondary">
                              {v.content}
                            </pre>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}

                <p className="text-[11px] text-muted-foreground">
                  「控制台激活」只影响 Langfuse 控制台里发起的会话/任务（按调用传给 Agent，不动全局设置）；
                  「推到 UDash」会写进 UDash 的设置，主界面聊天立刻用上。
                  取消推送只是让该槽位恢复默认，版本本身还留着。
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {/* 版本编辑器 */}
      <Modal
        open={editorOpen}
        title={editing ? `编辑版本：${editing.name}` : "新建版本"}
        onClose={() => setEditorOpen(false)}
        width={900}
        footer={
          <>
            <Button onClick={() => setEditorOpen(false)}>取消</Button>
            <Button
              variant="primary"
              onClick={() => void saveVersion()}
              disabled={!draftContent.trim() || !draftName.trim()}
            >
              保存
            </Button>
          </>
        }
      >
        {draftError ? <ErrorNote message={draftError} /> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="版本名" hint="自己认得出就行，例如「精简版」「加严格约束」">
            <Input value={draftName} onChange={(e) => setDraftName(e.target.value)} />
          </Field>
          <Field label="备注" hint="可选，记一下这版改了哪里">
            <Input value={draftNote} onChange={(e) => setDraftNote(e.target.value)} />
          </Field>
        </div>
        <Field
          label="内容"
          hint="可用的占位符（取决于槽位）：{workspaceRoot} / {toolDescs} / {skillsBlock} / {rulesBlock}"
        >
          <Textarea
            className="min-h-[380px] font-mono"
            value={draftContent}
            onChange={(e) => setDraftContent(e.target.value)}
          />
        </Field>
      </Modal>
    </div>
  );
}
