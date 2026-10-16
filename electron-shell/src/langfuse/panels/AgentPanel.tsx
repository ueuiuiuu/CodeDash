/**
 * Langfuse 控制台助手
 *
 * 结构：左列是会话，右列直接挂主界面的 **ChatPanel**（只把模式锁在 langfuse）。
 *
 * 为什么这里不再自己写一套对话界面：
 *   助手用的本来就是 UDash 原有的那一套 —— 同一个 agent-core 的 MainAgent 循环、
 *   同一份模型配置（设置页里配的 baseUrl/apiKey/model）、同一份权限模式与上下文窗口、
 *   同一套流式事件与工具渲染。控制台只是**换了一套工具面与 system prompt**
 *   （mode === "langfuse"，见 agent-core 的 tools/builtins/langfuse-tools.ts 与
 *   langfuse/langfuse-prompt.ts）。
 *   既然对话引擎没变，界面就没有理由另做一份：另做一份意味着排队/注入/停止、
 *   上下文占比、模型切换、工具卡片、ask_user 卡片、文件变更确认这些东西要再实现一遍，
 *   而且之后每次改 ChatPanel 都要记得同步这里 —— 这正是"看起来像另一个 agent"的来源。
 *
 * 与主界面的三处差别，都是为了控制台这个场景：
 *   1. ChatPanel 由本面板提供 currentSessionId，会话列表在左侧（主界面是右侧抽屉）；
 *   2. modeLock 把模式锁死在 langfuse —— 切到 agent/plan 会把文件读写工具重新放出来、
 *      换掉整套提示词，那就不是控制台助手了；
 *   3. 会话固定用「同步」上下文模式（见下面的 COMPRESSION_MODE）。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import ChatPanel from "../../components/ChatPanel";
import { agent } from "../../store/agent";
import { Button, cn } from "../ui-kit";

type SessionMeta = {
  id: string;
  title?: string;
  createdAt: number;
  /** 会话创建时固化的上下文模式。mode 只在创建时决定，之后改不了（见下面的提示） */
  compressionMode?: string;
};

/** 毫秒 → 「刚刚 / 3 分钟前 / 09-12 14:05」 */
function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 控制台助手的上下文模式：固定用「同步」。
 *
 * 同步 = 每轮把**全部历史轮次的原文**注入（不截断、不注入召回摘要），只有在 token 越过
 * syncHotThreshold(90%) 时做一次**阻塞压缩**：把较早的轮次换成一段摘要、写回会话，本轮
 * 立刻生效（实现见 agent-core 的 context/context-manager.ts 与 main-agent.ts 的压缩分支）。
 * 选它的原因：
 *   1. 平时前缀完全稳定，能吃到模型侧的前缀缓存 —— 这个助手的工具返回（整棵执行树、
 *      评分汇总）单条就很大，缓存命中对成本的影响比摘要省下来的那点 token 更值；
 *   2. 分析执行过程、核对分数这类任务需要看**原文**，摘要会把细节磨掉；
 *   3. 压缩是阻塞的、当场生效，不像异步模式要等下一轮；也不会像纯追加那样撞上
 *      上下文上限直接失败。
 * 代价是压缩那一刻要多等一次 LLM 调用（取决于历史有多长，通常几秒到几十秒）。
 */
const COMPRESSION_MODE = "sync";

export default function AgentPanel({
  workspaceRoot,
  visible = true,
}: {
  workspaceRoot: string;
  /** 这个面板当前是否在控制台里可见。它常驻挂载（见 LangfuseLayout），
   *  第一次可见时才去准备会话，避免从不用助手的用户在会话列表里多一个空会话 */
  visible?: boolean;
}) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 队列/活跃状态推送 → 触发重渲染，让「执行中」标记跟上 */
  const [, setTick] = useState(0);

  const bootedRef = useRef(false);
  /** 上一帧的活跃状态，用来识别「刚刚跑完一轮」 */
  const wasActiveRef = useRef(false);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await agent.listSessions(workspaceRoot);
      const list: SessionMeta[] = (res.sessions ?? [])
        .map((s: any) => ({
          id: s.id,
          title: s.title,
          createdAt: Number(s.createdAt) || 0,
          compressionMode: s.compressionMode,
        }))
        .sort((a, b) => b.createdAt - a.createdAt);
      setSessions(list);
      return list;
    } catch {
      setSessions([]);
      return [] as SessionMeta[];
    }
  }, [workspaceRoot]);

  const createSession = useCallback(async (): Promise<string | null> => {
    try {
      const created = await agent.createSession(workspaceRoot, COMPRESSION_MODE);
      const sid = created?.sessionId;
      if (!sid) return null;
      setActiveId(sid);
      await refreshSessions();
      return sid;
    } catch {
      return null;
    }
  }, [workspaceRoot, refreshSessions]);

  /**
   * 第一次可见时准备会话：拉列表；一个都没有就先建一个，让窗口一打开就能直接说话。
   *
   * 会话的标题是第一句提问的截断（由 ChatPanel 负责写），所以列表也要在一轮结束后刷新 ——
   * 否则新会话会一直显示「未命名会话」。
   */
  useEffect(() => {
    if (!visible || bootedRef.current) return;
    bootedRef.current = true;
    let cancelled = false;
    (async () => {
      const list = await refreshSessions();
      if (cancelled) return;
      if (list.length > 0) setActiveId(list[0].id);
      else await createSession();
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, refreshSessions, createSession]);

  // 活跃状态变化：跑完一轮就刷新会话列表，把新生成的标题带出来
  useEffect(() => {
    return agent.onActiveChange((active) => {
      setTick((t) => t + 1);
      if (wasActiveRef.current && !active) void refreshSessions();
      wasActiveRef.current = active;
    });
  }, [refreshSessions]);

  const removeSession = useCallback(
    async (sid: string) => {
      if (!window.confirm("删除这个会话？该操作不可撤销。")) return;
      try {
        await agent.deleteSession(sid);
      } catch {
        // 删除失败也继续刷新列表，让界面回到真实状态
      }
      const list = await refreshSessions();
      if (activeId === sid) setActiveId(list[0]?.id ?? null);
      if (list.length === 0) await createSession();
    },
    [activeId, refreshSessions, createSession],
  );

  return (
    <div className="flex h-full min-h-0">
      {/* ---------- 左：会话 ---------- */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-muted/30">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-2.5">
          <span className="text-xs font-bold text-foreground">会话</span>
          <span className="text-[11px] text-muted-foreground">{sessions.length}</span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            title="新建会话"
            onClick={() => createSession()}
          >
            ＋
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {sessions.length === 0 ? (
            <p className="px-2 py-3 text-[11px] text-muted-foreground">还没有会话</p>
          ) : (
            sessions.map((s) => {
              const active = s.id === activeId;
              const busy = agent.isSessionActiveSync(s.id);
              return (
                <div
                  key={s.id}
                  className={cn(
                    "group flex items-start gap-1.5 rounded-md px-2 py-1.5",
                    active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setActiveId(s.id)}
                    className="min-w-0 flex-1 text-left"
                    title={s.title ?? "未命名会话"}
                  >
                    <span className="flex items-center gap-1.5">
                      {busy ? (
                        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
                      ) : null}
                      <span className="truncate text-xs text-foreground">
                        {s.title ?? "未命名会话"}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      {relTime(s.createdAt)}
                      {/* 上下文模式在创建时固化、之后改不了。把与当前设定不一致的老会话标出来，
                          否则用户会以为「已经改成同步了」但它实际还在按异步跑。 */}
                      {s.compressionMode && s.compressionMode !== COMPRESSION_MODE ? (
                        <span
                          className="rounded bg-light-yellow/25 px-1 text-dark-yellow"
                          title={`这个会话创建于改动之前，仍按「${
                            s.compressionMode === "sync"
                              ? "同步"
                              : s.compressionMode === "manual"
                                ? "手动"
                                : "异步"
                          }」模式跑。想要同步，新建一个会话即可。`}
                        >
                          {s.compressionMode === "sync"
                            ? "同步"
                            : s.compressionMode === "manual"
                              ? "手动"
                              : "异步"}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    title="删除会话"
                    onClick={() => removeSession(s.id)}
                    className="mt-0.5 hidden shrink-0 text-[11px] text-muted-foreground hover:text-destructive group-hover:block"
                  >
                    ✕
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* ---------- 右：复用主界面的对话面板 ----------
          外面这层保持 UDASH 的字体与背景：ChatPanel 的样式建立在 App.css 的语义色
          （--bg / --fg / --border）上，放进 .lf-root 后字形会跟着 Tailwind 的字体走，
          看起来会和主界面不是一个软件。 */}
      <section className="udash-chat-host flex min-w-0 flex-1 flex-col">
        {activeId ? (
          <ChatPanel
            key={workspaceRoot}
            currentSessionId={activeId ?? undefined}
            workspaceRoot={workspaceRoot}
            defaultMode="langfuse"
            modeLock
            onSelectSession={setActiveId}
            // 助手只碰控制台数据，不读写文件，这三个回调在这里没有用处
            onRefreshTree={() => {}}
            onOpenDiff={() => {}}
            onBrowserNavigate={() => {}}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            正在准备会话…
          </div>
        )}
      </section>
    </div>
  );
}
