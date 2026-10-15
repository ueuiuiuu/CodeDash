/**
 * Langfuse 控制台布局
 *
 * 与 LearnLayout / CleanLayout 的关键差别：**不复用 App.css 的类名**，整体渲染在
 * Tailwind 子树里，根元素是 `.lf-root`。样式隔离的原理见 src/langfuse/index.css
 * 与 src/layers.css 的注释。
 *
 * 为什么要独立布局而不是塞进现有布局：
 *   - App.css 第 12 行有一条未分层的通配重置 `* { margin:0; padding:0 }`。
 *     分层之后它已经压不过 Tailwind 的工具类，但前提是 Langfuse 的组件确实渲染在
 *     `.lf-root` 内、且不引用 App.css 的任何类名。独立布局让这个前提成为结构保证，
 *     而不是靠人记住"别用那些类名"。
 *   - 控制台有自己的信息架构（数据集/评测器/规则/任务/结果/追踪），与 IDE 三栏
 *     布局没有共同点，硬塞进去只会两边都别扭。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import "../langfuse/index.css";

import { useT } from "../i18n";
import { Button, cn } from "../langfuse/ui-kit";
import DatasetsPanel from "../langfuse/panels/DatasetsPanel";
import EvaluatorsPanel from "../langfuse/panels/EvaluatorsPanel";
import RulesPanel from "../langfuse/panels/RulesPanel";
import RunsPanel from "../langfuse/panels/RunsPanel";
import ScoresPanel from "../langfuse/panels/ScoresPanel";
import TracesPanel from "../langfuse/panels/TracesPanel";
import SettingsPanel from "../langfuse/panels/SettingsPanel";

type Section = "datasets" | "evaluators" | "rules" | "runs" | "scores" | "traces" | "settings";

const SECTIONS: Array<{ id: Section; icon: string; labelKey: string }> = [
  { id: "datasets", icon: "▦", labelKey: "langfuse.nav.datasets" },
  { id: "evaluators", icon: "⚖", labelKey: "langfuse.nav.evaluators" },
  { id: "rules", icon: "⌘", labelKey: "langfuse.nav.rules" },
  { id: "runs", icon: "▶", labelKey: "langfuse.nav.runs" },
  { id: "scores", icon: "★", labelKey: "langfuse.nav.scores" },
  { id: "traces", icon: "≡", labelKey: "langfuse.nav.traces" },
  { id: "settings", icon: "⚙", labelKey: "langfuse.nav.settings" },
];

type Props = {
  workspaceRoot: string;
  isActive: boolean;
  windowMaximized: boolean;
  onExitProject: () => void;
  onWindowMinimize: () => void;
  onWindowMaximize: () => void;
  onWindowClose: () => void;
};

export default function LangfuseLayout(props: Props) {
  const {
    workspaceRoot,
    isActive,
    windowMaximized,
    onExitProject,
    onWindowMinimize,
    onWindowMaximize,
    onWindowClose,
  } = props;
  const t = useT();
  const [section, setSection] = useState<Section>("datasets");
  /**
   * 跨面板跳转的目标会话。
   *
   * 面板之间需要互相"指路"（任务 → 追踪定位到该会话、任务 → 评测结果），
   * 但没有引入路由库 —— 控制台的视图切换本来就是组件 state，这里再加一个
   * "焦点会话"就够用，不值得为它引一套路由。
   */
  const [focusSessionId, setFocusSessionId] = useState<string | null>(null);

  const navigate = useCallback(
    (next: Section, opts?: { sessionId?: string }) => {
      setSection(next);
      setFocusSessionId(opts?.sessionId ?? null);
    },
    [],
  );

  /**
   * 主题桥接：UDASH 用 html[data-theme="dark|light|yellow|green"]，
   * 而 Langfuse 的样式体系用 `.dark` 类（见 globals.css 的
   * `@custom-variant dark (&:where(.lf-dark, .lf-dark *))`）。
   *
   * 观察 data-theme 的变化（和 EditorPanel 监听 Monaco 主题用的是同一个做法），
   * 映射到 .lf-root 上的 .lf-dark。yellow / green 在 Langfuse 里没有对应主题，
   * 回退到浅色 —— 强行映射成一个色相不对的主题比回退更难用。
   */
  const [dark, setDark] = useState(
    () => (document.documentElement.getAttribute("data-theme") ?? "dark") === "dark",
  );
  useEffect(() => {
    const read = () =>
      setDark((document.documentElement.getAttribute("data-theme") ?? "dark") === "dark");
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  const content = useMemo(() => {
    switch (section) {
      case "datasets":
        return <DatasetsPanel />;
      case "evaluators":
        return <EvaluatorsPanel />;
      case "rules":
        return <RulesPanel onNavigate={navigate} />;
      case "runs":
        return <RunsPanel workspaceRoot={workspaceRoot} onNavigate={navigate} />;
      case "scores":
        return <ScoresPanel onNavigate={navigate} />;
      case "traces":
        return (
          <TracesPanel
            focusSessionId={focusSessionId}
            onFocusHandled={() => setFocusSessionId(null)}
          />
        );
      case "settings":
        return <SettingsPanel defaultWorkspaceRoot={workspaceRoot} />;
      default:
        return null;
    }
  }, [section, workspaceRoot, focusSessionId, navigate]);

  return (
    <div
      className={cn("lf-root flex h-full flex-col", dark && "lf-dark")}
      data-langfuse-active={isActive ? "true" : "false"}
    >
      {/* 顶栏：与 UDASH 其余布局的工具栏风格不同，这里是控制台自己的窄标题栏 */}
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border bg-header px-3 text-header-foreground">
        <span className="text-xs font-bold tracking-wide">Langfuse</span>
        <span className="truncate text-[11px] text-muted-foreground" title={workspaceRoot}>
          {workspaceRoot}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onExitProject} title={t("langfuse.exit")}>
            {t("langfuse.exit")}
          </Button>
          <span className="mx-1 h-4 w-px bg-border" />
          <Button variant="ghost" size="sm" onClick={onWindowMinimize} title="最小化">
            ─
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onWindowMaximize}
            title={windowMaximized ? "还原" : "最大化"}
          >
            {windowMaximized ? "❐" : "□"}
          </Button>
          <Button variant="ghost" size="sm" onClick={onWindowClose} title="关闭">
            ✕
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 左栏导航 */}
        <nav className="flex w-40 shrink-0 flex-col gap-0.5 border-r border-border bg-muted/40 p-2">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                section === s.id
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
              )}
            >
              <span className="w-3.5 shrink-0 text-center text-xs opacity-70">{s.icon}</span>
              <span className="truncate">{t(s.labelKey)}</span>
            </button>
          ))}
        </nav>

        {/* 内容区 */}
        <main className="min-w-0 flex-1 overflow-auto bg-background p-4">{content}</main>
      </div>
    </div>
  );
}
